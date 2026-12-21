/**
 * What the Void Link app reads from the QR of the Painel de controle (src/desktop/pairingQr.ts on the server):
 * voidlink://pair?server=<https address>&code=<32 characters>. Anything else is refused before any request is made,
 * so a QR from elsewhere can never send the app to another server.
 */
export interface PairingLink { server: string; code: string }

export const pairingCode = /^[A-Za-z0-9_-]{32}$/;

export function parsePairingLink(text: string): PairingLink | { error: string } {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return { error: "Esse QR não é de pareamento do VOID." }; }
  if (url.protocol !== "voidlink:" || url.hostname !== "pair") return { error: "Esse QR não é de pareamento do VOID." };
  const code = url.searchParams.get("code") ?? "";
  const address = url.searchParams.get("server") ?? "";
  if (!pairingCode.test(code)) return { error: "O código do QR está incompleto. Gere outro no Painel de controle." };
  let server: URL;
  try { server = new URL(address); } catch { return { error: "O endereço do VOID no QR é inválido." }; }
  // Only the hosted VOID, over HTTPS, with no user, password, path or query: the token will be sent there.
  if (server.protocol !== "https:" || server.username || server.password || (server.pathname !== "/" && server.pathname !== "") ||
    server.search || server.hash || !server.hostname.includes(".")) {
    return { error: "O QR precisa vir do VOID na internet (https). O VOID local não alcança o celular." };
  }
  return { server: server.origin, code };
}

/** The phone's name as the server accepts it: letters, digits, spaces, dot, underscore and dash, up to 60. */
export function deviceName(model: string): string {
  const clean = model.normalize("NFC").replace(/[^\p{L}\p{N} ._-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  return clean || "Celular";
}

/** "agora", "há 5 min", "há 2 h", "há 3 dias". */
export function ago(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return `há ${days} ${days === 1 ? "dia" : "dias"}`;
}
