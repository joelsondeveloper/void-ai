// The owner's voiceprint between the person's devices, on the device's side (docs/research/voice-owner.md, addendum of
// 24/12/2026). Off until the person agrees. The seal and the code are in src/web/owner-sync.ts; the server keeps what it
// cannot open (src/web/owner-vault.ts). The fetch, the stores and the clock are injectable: the tests run several devices.
import { inviteId, newCode, newGroupKey, newId, openGroupKey, openPrint, ownerPrintFormat, sealGroupKey, sealPrint, staleMs, syncConsent,
  type PrintPackage, type Sealed, type SyncCheck, type SyncStatus } from "../../src/web/owner-sync.ts";
import { browserOwnerStore, ownerModelId, type OwnerRecord, type OwnerStore } from "./owner-store.ts";
import { api } from "./session.ts";
import { voiceTrace } from "./voice-recorder.ts";

/** This device's place in the group. No secret: the key is in the encrypted store. */
export interface SyncLink {
  device: string;
  group: string;
  /** The last generation this device saw. The server going back to an older one is refused. */
  generation: number;
  checkedAt: number;
  /** A new enrolment that did not reach the server yet. */
  unsent?: true;
}
type Kept = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const linkKey = "void:voz-sync";
/** An erasure the server did not hear of yet. */
const erasureKey = "void:voz-apagar";

/**
 * `off`: not shared. `same`, `changed`: up to date. `erased`: erased on another device, and now here. `stopped`: no
 * longer shared, the copy stays. `offline`: the server did not answer. `stale`: it did not for so long that the
 * voiceprint must not be used.
 */
export type SyncNews = "off" | "same" | "changed" | "erased" | "stopped" | "offline" | "stale";

/** A refusal with a text for the person. */
export class SyncError extends Error {}

const parse = <T>(text: string | null): T | undefined => {
  if (!text) return undefined;
  try { return JSON.parse(text) as T; } catch { return undefined; }
};

export class OwnerSync {
  private checking: Promise<SyncNews> | undefined;

  constructor(private readonly store: OwnerStore, private readonly kept: () => Kept | undefined,
    private readonly fetcher: (path: string, init?: RequestInit) => Promise<Response> = api, private readonly now: () => number = Date.now) {}

  link(): SyncLink | undefined { return parse<SyncLink>(this.kept()?.getItem(linkKey) ?? null); }
  /** Whether an erasure still waits for the server. */
  erasurePending(): boolean { return !!this.kept()?.getItem(erasureKey); }

  private keep(link: SyncLink) { this.kept()?.setItem(linkKey, JSON.stringify(link)); }
  private unlink() { this.kept()?.removeItem(linkKey); }

  private async call<T>(action: string, payload?: object): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher("/api/voice-print" + action, { cache: "no-store", signal: AbortSignal.timeout(8_000),
        ...(payload ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) } : {}) });
    } catch { throw new SyncError("Não consegui falar com o servidor. Confira a internet e tente de novo."); }
    const answer = await response.json().catch(() => undefined) as T & { error?: { message?: string } } | undefined;
    if (!response.ok || !answer) throw new SyncError(answer?.error?.message ?? "O servidor não aceitou o pedido. Tente de novo.");
    return answer;
  }

  status(): Promise<SyncStatus> { return this.call<SyncStatus>(""); }

  private async send(record: OwnerRecord, key: Uint8Array, link: SyncLink): Promise<SyncLink> {
    const label = { group: link.group, generation: link.generation + 1, format: ownerPrintFormat };
    await this.call("", { device: link.device, ...label, consent: syncConsent, ...await sealPrint(key, record, label) });
    const sent: SyncLink = { device: link.device, group: link.group, generation: label.generation, checkedAt: this.now() };
    this.keep(sent);
    return sent;
  }

  /** The person agreed: a new key, and the voiceprint of this device sealed with it goes to the server. */
  async start(record: OwnerRecord): Promise<void> {
    if (record.model !== ownerModelId) throw new SyncError("Cadastre a sua voz de novo antes de sincronizar.");
    const { state, generation } = await this.status();
    if (state === "active") throw new SyncError("Já há uma voz sincronizada na sua conta. Use a dela ou apague-a antes.");
    const key = newGroupKey();
    await this.store.saveGroupKey(key);
    try { await this.send(record, key, { device: newId(), group: newId(), generation, checkedAt: this.now() }); }
    catch (error) { await this.store.saveGroupKey(undefined); throw error; }
    voiceTrace.add("dono.sync", { acao: "ligada" });
  }

  /** A code for one new device. Only the sealed key goes to the server; the code is shown here and nowhere else. */
  async invite(): Promise<{ code: string; expiresAt: number }> {
    const link = this.link();
    const key = link && await this.store.loadGroupKey();
    if (!link || !key) throw new SyncError("Este aparelho não está sincronizado.");
    const code = newCode();
    const { expiresAt } = await this.call<{ expiresAt: number }>("/invite",
      { id: await inviteId(code), group: link.group, ...await sealGroupKey(code, key, link.group) });
    return { code, expiresAt };
  }

  /** The new device: the key by the code, then the voiceprint, kept on this device. */
  async join(code: string): Promise<OwnerRecord> {
    const device = newId();
    const { key: sealed, print } = await this.call<{ key: Sealed; print: PrintPackage }>("/join", { id: await inviteId(code), device });
    if (print.format !== ownerPrintFormat) throw new SyncError("A voz da sua conta foi feita com outra versão do modelo. Atualize o VOID nos dois aparelhos ou cadastre de novo.");
    let key: Uint8Array;
    let record: OwnerRecord;
    try {
      key = await openGroupKey(code, sealed, print.group);
      record = { model: ownerModelId, prints: [], ...await openPrint(key, print, print) };
    } catch { throw new SyncError("O pacote recebido não abriu com este código. Gere outro e tente de novo."); }
    await this.store.save(record);
    await this.store.saveGroupKey(key);
    this.keep({ device, group: print.group, generation: print.generation, checkedAt: this.now() });
    voiceTrace.add("dono.sync", { acao: "recebida" });
    return record;
  }

  /** A new enrolment on a device that shares: the others get it. False: it stays here and is sent at the next check. */
  async replace(): Promise<boolean> {
    const link = this.link();
    if (!link) return true;
    this.keep({ ...link, unsent: true });
    const news = await this.refresh();
    return news !== "offline" && news !== "stale";
  }

  /** Asks the server what changed, at most once at a time. Without a link or an erasure to tell, asks nothing. */
  refresh(): Promise<SyncNews> {
    return this.checking ??= this.check().finally(() => { this.checking = undefined; });
  }

  private async check(): Promise<SyncNews> {
    await this.tellErasure();
    const link = this.link();
    if (!link) return "off";
    try {
      const news = await this.compare(link);
      if (news !== "same") voiceTrace.add("dono.sync", { novidade: news });
      return news;
    } catch (error) {
      const stale = Math.abs(this.now() - link.checkedAt) > staleMs;
      voiceTrace.add("dono.sync", { novidade: stale ? "sem contato há 7 dias" : "sem resposta", motivo: error instanceof SyncError ? "servidor" : "pacote" });
      return stale ? "stale" : "offline";
    }
  }

  private async compare(link: SyncLink): Promise<SyncNews> {
    const answer = await this.call<SyncCheck>("/check", { device: link.device, group: link.group, generation: link.generation });
    if (answer.state === "erased") {
      // A voice enrolled here after that erasure was agreed to again: it stays, on this device only.
      if (link.unsent) await this.store.saveGroupKey(undefined);
      else await this.store.erase();
      this.unlink();
      // Not heard: the server goes on listing this device as one that has not erased.
      await this.call("/confirm", { device: link.device }).catch(() => {});
      return link.unsent ? "stopped" : "erased";
    }
    if (answer.state === "stopped") {
      this.unlink();
      await this.store.saveGroupKey(undefined);
      return "stopped";
    }
    if (answer.generation < link.generation) throw new Error("geração antiga");
    const key = await this.store.loadGroupKey();
    if (!key) throw new Error("sem a chave");
    const record = link.unsent && await this.store.load();
    if (record) {
      await this.send(record, key, { ...link, generation: answer.generation });
      return "changed";
    }
    if (answer.generation === link.generation) {
      this.keep({ ...link, checkedAt: this.now() });
      return "same";
    }
    const print = answer.print;
    if (!print || print.group !== link.group || print.generation !== answer.generation || print.format !== ownerPrintFormat) throw new Error("pacote de outra versão");
    await this.store.save({ model: ownerModelId, prints: [], ...await openPrint(key, print, print) });
    this.keep({ device: link.device, group: link.group, generation: print.generation, checkedAt: this.now() });
    return "changed";
  }

  /** Stops sharing: the server deletes its package, and each device keeps its own copy. */
  async stop(): Promise<void> {
    const link = this.link();
    if (!link) return;
    await this.call("/stop", { group: link.group });
    this.unlink();
    await this.store.saveGroupKey(undefined);
    voiceTrace.add("dono.sync", { acao: "desligada" });
  }

  /**
   * "Apagar minha voz": gone from this device at once, then from the server, which tells the others. False when the
   * server did not hear: it is told at the next check. `group`: the account's, for a device that does not share.
   */
  async erase(group = this.link()?.group): Promise<boolean> {
    if (group) this.kept()?.setItem(erasureKey, JSON.stringify({ group, device: this.link()?.device }));
    // The link last: the other tabs of this browser look again when it goes, and must find nothing.
    await this.store.erase();
    this.unlink();
    return this.tellErasure();
  }

  private async tellErasure(): Promise<boolean> {
    const waiting = parse<{ group: string; device?: string }>(this.kept()?.getItem(erasureKey) ?? null);
    if (!waiting) return true;
    try {
      await this.call("/erase", { group: waiting.group });
      if (waiting.device) await this.call("/confirm", { device: waiting.device });
      this.kept()?.removeItem(erasureKey);
      return true;
    } catch { return false; }
  }
}

export const ownerSync = new OwnerSync(browserOwnerStore, () => typeof localStorage === "undefined" ? undefined : localStorage);
