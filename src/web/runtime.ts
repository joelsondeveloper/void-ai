import { cause } from "./logCause.js";
import { demoProvider } from "./demo-provider.js";
import { MainAgent } from "../agents/MainAgent.js";
import { AgentRenderer } from "../agents/AgentRenderer.js";
import { DevAgent } from "../agents/DevAgent.js";
import { ResearchAgent } from "../agents/ResearchAgent.js";
import { SqlResearchVault, vaultOptions } from "../research/ResearchVault.js";
import { researchWebFromEnv, type ResearchWeb } from "../research/web.js";
import { SqlConversationStore } from "../conversation/ConversationStore.js";
import { SqlMemoryStore } from "../conversation/MemoryStore.js";
import { SqlCheckpointStore } from "../governance/CheckpointStore.js";
import { ExecutionGovernance } from "../governance/ExecutionGovernance.js";
import { resolveEffort, type ExplicitEffort } from "../governance/effort.js";
import { logGeneration } from "../models/generationTrace.js";
import { ModelRouter } from "../models/ModelRouter.js";
import { freeFallbackModels, liveModelRoutes } from "../models/modelSelection.js";
import { OpenRouterFreeCatalog } from "../models/providers/OpenRouterFreeCatalog.js";
import { OpenRouterProvider, type OpenRouterDiagnostic } from "../models/providers/OpenRouterProvider.js";
import { PaidRoutingProvider, withoutFreeAuthor } from "../models/providers/PaidRoutingProvider.js";
import { keyCreditReader, maxCapUsd, PaidBudget, type KeyCredit, type PaidSettings } from "../models/paidBudget.js";
import { paidModelConfig, priceCap, type PaidModelConfig } from "../models/paidModels.js";
import { AgentRegistry } from "../runtime/AgentRegistry.js";
import { AgentRuntime } from "../runtime/AgentRuntime.js";
import type { ModelProvider, ModelRoutes } from "../types/model.js";
import { UsageWindows } from "../governance/UsageWindows.js";
import type { SystemInfo } from "./contracts.js";
import { ProviderUsage } from "./provider-usage.js";
import { createAccountReader, emptyAccount } from "./provider-accounts.js";
import type { PaidUsage, ProviderDashboard } from "./provider-contracts.js";
import { createVoiceService, voiceConfiguration } from "./voice.js";
import { listeningConfiguration } from "./voice-listening.js";

import { interfaceCommand, interfaceIntent } from "./ui-intents.js";
import { UiRuntimeService } from "./ui-runtime.js";
import { SqlAuthStore } from "./auth.js";
import { SqlOwnerVault } from "./owner-vault.js";
import { SqlWebState } from "./state.js";
import { ComponentRegistry } from "./ComponentRegistry.js";
import { databaseFromEnv } from "../storage/index.js";
import type { Database } from "../storage/database.js";
import { previewPermission } from "./render-contracts.js";
import { SecretaryService } from "../secretary/SecretaryService.js";
import { SecretarySignal } from "../secretary/signal.js";
import { SecretaryStore } from "../secretary/SecretaryStore.js";
import { DesktopStore } from "../desktop/DesktopStore.js";
import { DesktopService, type DesktopOptions } from "../desktop/DesktopService.js";
import { SpotifyApi, spotifyConfig, type SpotifyConfig, type SpotifyOptions } from "../desktop/spotifyApi.js";
import { createPush, type Push } from "../desktop/push.js";
import { createFcm, type Fcm } from "../desktop/fcm.js";

export { mockProviderId } from "./demo-provider.js";

export function createWebRuntime(options: {
  /** The local SQLite file, used when there is no database. */
  filename: string;
  /** Overrides the database chosen by the environment (tests). null keeps the SQLite file. */
  database?: Database | null; live?: boolean; key?: string; maxCalls?: number; mockDelay?: number; mock?: ModelProvider;
  voiceEnv?: NodeJS.ProcessEnv; accountFetch?: typeof fetch;
  /** Overrides the research web (tests). null turns web research off. */
  researchWeb?: ResearchWeb | null;
  /** Overrides the paid routing from the environment (tests). null turns it off. */
  paid?: { config: PaidModelConfig; readKey?: () => Promise<KeyCredit>; now?: () => number } | null;
  /** false on a serverless host: expired research is then swept by the daily cron route, not by a timer. */
  periodicPurge?: boolean;
  /** The Void Link's wake signal. Defaults to Ably with ABLY_API_KEY (tests pass a fake). */
  push?: Push;
  /** The wake signal of Android devices. Defaults to FCM with FIREBASE_SERVICE_ACCOUNT (tests pass a fake). */
  fcm?: Fcm;
  desktopOptions?: DesktopOptions;
  /** The secretary's clock (tests), and whether it only reads: a preview neither writes nor speaks. */
  secretary?: { now?: () => number; readOnly?: boolean };
  /** Overrides Spotify's variables (tests, with a fake fetch). null turns it off. */
  spotify?: (SpotifyOptions & { config: SpotifyConfig }) | null;
}) {
  const mode: SystemInfo["mode"] = options.live ? "LIVE" : "MOCK";
  const local = options.mock ?? demoProvider(options.mockDelay ?? 850);
  // DATABASE_URL present: Postgres, shared by every store. Otherwise each store opens the local SQLite file.
  const owned = options.database === undefined ? databaseFromEnv() : undefined;
  const storage = options.database ?? owned ?? options.filename;
  const usage = options.live ? new UsageWindows(storage) : undefined;
  const voiceEnv = options.voiceEnv ?? ({} as NodeJS.ProcessEnv);
  const voiceConfig = voiceConfiguration(voiceEnv);
  const providerUsage = new ProviderUsage(storage, Date.now, voiceConfig.caps);
  const listening = listeningConfiguration(voiceEnv);
  const voiceAllowed = voiceEnv.VOID_ELEVENLABS_TTS?.trim() === "1";
  const voiceEnabled = voiceAllowed && voiceConfig.valid;
  const voiceStatus = { enabled: voiceEnabled, issue: voiceEnabled ? null : voiceAllowed
    // Plain words: the panel shows this in Voz. The names of the variables are in Avançado → Voz de saída.
    ? voiceConfig.issue ? "Um valor da ElevenLabs no servidor é inválido; veja Avançado → Voz de saída."
      : "Confira a chave, o ID da voz e o modelo da ElevenLabs no servidor."
    : "ElevenLabs desligada no servidor; veja como ligar em Avançado → Voz de saída." };
  const account = createAccountReader({
    ...(options.key ? { openrouter: options.key } : {}),
    ...(voiceConfig.key ? { elevenlabs: voiceConfig.key } : {}),
  }, options.accountFetch);
  const voice = voiceEnabled ? createVoiceService(voiceEnv, fetch, Date.now, providerUsage) : undefined;
  // Paid models: on the roles of src/models/paidModels.ts, only from the allowlist, only while the 5-hour and weekly
  // quotas allow (src/models/paidBudget.ts). Off when no paid model is chosen.
  const paidConfig = options.paid !== undefined ? options.paid?.config : options.live ? paidModelConfig(process.env) : undefined;
  const paidBudget = paidConfig && options.live && options.key ? new PaidBudget({ storage,
    readKey: options.paid?.readKey ?? keyCreditReader(options.key, options.accountFetch),
    ...(options.paid?.now ? { now: options.paid.now } : {}),
    monthlyCreditUsd: paidConfig.monthlyCreditUsd,
    ...(paidConfig.sessionUsd === undefined ? {} : { sessionUsd: paidConfig.sessionUsd }),
    ...(paidConfig.weekUsd === undefined ? {} : { weekUsd: paidConfig.weekUsd }) }) : undefined;
  const recordPaid = (event: Readonly<OpenRouterDiagnostic>) => {
    if (!paidBudget || !event.paid || event.httpStatus === undefined || !paidConfig) return;
    const tokens = event.usage;
    // usage.cost is the real cost. Without it, the price cap gives an upper bound, so the budget never undercounts.
    const price = priceCap(paidConfig, event.requestedModel ?? "");
    const costUsd = event.costUsd ?? (tokens ? (tokens.inputTokens * price.prompt + tokens.outputTokens * price.completion) / 1e6 : 0);
    void paidBudget.record({ role: event.paid, model: event.returnedModel ?? event.requestedModel ?? "unknown", costUsd,
      ...(event.trace?.executionId ? { turnId: event.trace.executionId } : {}),
      ...(tokens ? { inputTokens: tokens.inputTokens, outputTokens: tokens.outputTokens } : {}),
      ...(event.cachedTokens === undefined ? {} : { cachedTokens: event.cachedTokens }) });
  };
  const openRouter = options.live && options.key
    ? new OpenRouterProvider(options.key, (event) => {
      logGeneration("provider", event);
      if (event.elapsedMs !== undefined) void usage?.record(event.usage, event.failure !== undefined);
      void providerUsage.openRouter(event);
      try { recordPaid(event); } catch { console.warn("VOID web: falha ao gravar o custo de uma chamada paga."); }
    }, new OpenRouterFreeCatalog(), freeFallbackModels) : undefined;
  const free = openRouter && withoutFreeAuthor(openRouter);
  const live = free && paidBudget && paidConfig
    ? new PaidRoutingProvider(free, paidBudget, paidConfig)
    : free;
  const provider = options.live ? live : local;
  const routes = (effort: ExplicitEffort): ModelRoutes => {
    const definitions = registry.list().map(({ definition }) => definition);
    if (options.live) return liveModelRoutes(effort, process.env, definitions);
    const route = (model: string) => ({ providerId: local.id, model, maxOutputTokens: 1600 });
    return { decision: route("main-local"), synthesis: route("main-local"),
      ...Object.fromEntries(definitions.flatMap(({ id, model }) => model ? [[id, route(model.configKey.toLowerCase() + "-local")]] : [])) };
  };
  const limits = options.maxCalls === undefined ? {} : { calls: options.maxCalls };
  resolveEffort("auto", limits);
  const router = new ModelRouter(provider ? [provider] : []);
  const registry = new AgentRegistry();
  const defaults = { providerId: options.live ? "openrouter" : local.id, model: options.live ? "openrouter/free" : "main-local" };
  const dev = new DevAgent(router, defaults);
  registry.register(dev);
  const ui = new UiRuntimeService();
  const components = new ComponentRegistry(storage);
  dev.registerUiAuthor(registry);
  const renderer = new AgentRenderer(router, components, ui, defaults);
  registry.register(renderer);
  renderer.register(registry);
  // LIVE researches on the web (VOID_WEB_RESEARCH=off turns it off). MOCK keeps the evidence synthesizer: its scripted
  // provider has no tool calls and there is nothing to search.
  const configuredWeb = options.researchWeb !== undefined ? options.researchWeb ?? undefined
    : options.live ? researchWebFromEnv(process.env, { onSearchCall: (event) => { void providerUsage.search(event); } }) : undefined;
  // The research vault: what each web research found, kept for a short time in its own tables of the same file.
  // It is not the user's memory and never reaches it. Expired notes go at startup and every few hours (on a serverless
  // host: at each cold start, when the list is read and once a day by the cron route).
  const research = new SqlResearchVault(storage, vaultOptions(process.env));
  const purgeResearch = () => { void research.purgeExpired().catch(() => { console.warn("VOID web: a limpeza do cofre falhou; a próxima rodada tenta de novo."); }); };
  purgeResearch();
  const purge = options.periodicPurge === false ? undefined : setInterval(purgeResearch, 6 * 3_600_000);
  purge?.unref();
  const researchWeb = configuredWeb ? { ...configuredWeb, vault: configuredWeb.vault ?? research } : undefined;
  registry.register(new ResearchAgent(router, defaults, researchWeb));
  const agentRuntime = new AgentRuntime(registry, (event) => { void components.trace(event); });
  const permissions = registry.capabilities();
  permissions.add(previewPermission);
  const conversations = new SqlConversationStore(storage);
  // What the web API keeps between requests: running turns, notices, interface actions.
  const state = new SqlWebState(storage);
  const auth = new SqlAuthStore(storage);
  // The owner's voiceprint shared between devices: a package this server cannot open.
  const ownerVault = new SqlOwnerVault(storage);
  // The user's memory: in the host's own database, plain text. Only the "tools" mode reads it.
  const memory = new SqlMemoryStore(storage);
  const checkpoints = new SqlCheckpointStore(storage);
  const governance = new ExecutionGovernance(agentRuntime, checkpoints, {
    trustedLocalProviders: options.live ? [] : [local.id],
  });
  // The DesktopAgent: paired PCs, their action queue and the wake signal of the Void Link (src/desktop).
  const desktopStore = new DesktopStore(storage);
  // Spotify by the Web API exists only with SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET and VOID_SPOTIFY_TOKEN_KEY.
  const spotifySettings = options.spotify === null ? undefined : options.spotify?.config ?? spotifyConfig(process.env);
  const spotify = spotifySettings && new SpotifyApi(spotifySettings, desktopStore, options.spotify ?? {});
  const desktop = new DesktopService(desktopStore, options.push ?? createPush(process.env.ABLY_API_KEY),
    { fcm: options.fcm ?? createFcm(process.env.FIREBASE_SERVICE_ACCOUNT), ...options.desktopOptions, ...(spotify ? { spotify } : {}) });
  // The secretary (src/secretary): reminders, tasks and hours. It works without a paired device, and shares the open
  // question of the session with the Void Link, so "sim" always answers the last thing asked.
  const secretaryNow = options.secretary?.now ?? Date.now;
  const secretaryStore = new SecretaryStore(storage, secretaryNow, { readOnly: options.secretary?.readOnly === true });
  const secretary = new SecretaryService(secretaryStore, desktopStore, secretaryNow);
  const secretarySignal = new SecretarySignal({ coming: () => secretary.coming(), swapSignalled: (marks) => secretaryStore.swapSignalled(marks) }, desktop,
    (error) => { console.warn(`VOID secretário: os aparelhos não foram avisados da mudança: ${cause(error)}`); });
  secretaryStore.onWrite = () => secretarySignal.changed();
  const main = new MainAgent(router, registry, governance, conversations, {
    // The live server talks in free text with tool calling by default. VOID_CONVERSATION_MODE=decision restores the
    // strict-JSON coordinator. MOCK keeps the coordinator because its local provider only understands that format.
    ...(options.live && !process.env.VOID_CONVERSATION_MODE ? { conversationMode: "tools" as const } : {}),
    // The catalog reaches the model only when a PC is paired; plain commands are recognized either way.
    desktop: { command: async (turn) => await secretary.command(turn) ?? desktop.spokenCommand(turn),
      tools: async (turn) => [...secretary.tools(turn), ...await desktop.offeredTools(turn)] },
    ...defaults, routesForEffort: routes, componentCatalog: (sessionId) => components.catalog(sessionId), memory,
    // The user gets a generic failure; the server log gets its cause, without secrets.
    onTurnFailure: (error) => { console.error(`VOID web: o turno falhou: ${cause(error)}`); },
    // Failures the user never sees (a summary that did not come, a memory write refused) at least reach the server log.
    onCommunicationIssue: (kind) => { console.warn(`VOID web: falha interna (${kind}); a conversa seguiu sem essa parte.`); },
    // Plain interface commands ("abre o workspace") always reach the interface: the host runs them when the model does not.
    shortcut: interfaceCommand,
    // And when the model answers an interface request without acting, it is asked once more, now required to act.
    interfaceIntent,
    // Every web research is stored in the vault; follow-ups ("mostra as fontes", "detalha") read it without a model.
    research,
    // With a real model behind it, the memory agent decides what to keep after each turn. MOCK keeps the fixed rules:
    // its scripted provider cannot answer the agent.
    memoryAgent: !!options.live,
    // The spoken answer to a Void Link, routine or Spotify action comes from the real model (VOID_ACTION_NARRATION=off: the fixed sentences).
    narrateActions: !!options.live && process.env.VOID_ACTION_NARRATION?.trim().toLowerCase() !== "off",
    ...(paidBudget ? { quotaNotice: () => paidBudget.notice() } : {}),
    specialist: (task, context, maxDelegations) => agentRuntime.execute(task, context, maxDelegations),
    tool: (call, resources, context, maxTasks) => agentRuntime.invokeTool("main-agent", call, resources, context, {
      maxTasks,
    }),
  });
  async function providerDashboard(): Promise<ProviderDashboard> {
    const at = Date.now();
    const routerAccount = emptyAccount(options.key ? "not_checked" : "not_configured", at);
    const voiceAccount = emptyAccount(voiceConfig.key ? "not_checked" : "not_configured", at);
    const configured = new Set<string>(freeFallbackModels);
    for (const effort of ["low", "medium", "high", "max"] as const) {
      try { for (const route of Object.values(liveModelRoutes(effort, process.env, registry.list().map(({ definition }) => definition)))) {
        configured.add(route.model);
      } }
      catch { /* Invalid route settings are already reported by system(). */ }
    }
    const since = providerUsage.since();
    const routerReport = await providerUsage.report("openrouter", [...configured], since);
    const legacy = (await usage?.snapshot())?.find(({ hours }) => hours === 168);
    return {
      since, voiceLimits: await providerUsage.voiceLimits(),
      legacy: legacy ? { attempts: Math.max(0, legacy.attempts - routerReport.totals.attempts),
        failed: Math.max(0, legacy.failed - routerReport.totals.failed) } : null,
      providers: [
        { provider: "openrouter", enabled: !!live, account: routerAccount, ...routerReport },
        { provider: "elevenlabs", enabled: voiceEnabled, account: voiceAccount,
          ...await providerUsage.report("elevenlabs", voiceConfig.model ? [voiceConfig.model] : [], since) },
      ],
    };
  }
  /** The paid quotas for the panel, or null when no paid model is configured. */
  async function paidUsage(): Promise<PaidUsage | null> {
    if (!paidBudget) return null;
    let freeModel: string | null = null;
    try { const free = routes("medium"); freeModel = (free.conversation ?? free.decision).model; }
    catch { /* Invalid route settings are already reported by system(). */ }
    const status = await paidBudget.status(), strongModel = paidConfig?.strong ?? null;
    const models = { ...paidConfig?.models, ...(status.settings.strong && strongModel ? { conversation: strongModel } : {}) };
    return { ...status, models, strongModel, freeModel, maxCapUsd };
  }
  /** Waits for the writes started from callbacks (usage, costs, traces): before a function is suspended or closed. */
  async function flush(): Promise<void> {
    await Promise.all([usage?.flush(), providerUsage.flush(), paidBudget?.flush(), components.flush(), state.flush(), secretarySignal.settled()]);
  }
  return {
    /** A conversation and what was kept only for it. Memory records and research notes are the user's and stay. */
    async deleteSession(sessionId: string): Promise<void> {
      await state.flush();
      for (const execution of await conversations.deleteSession(sessionId)) await checkpoints.delete(execution);
      await research.unlinkSession(sessionId);
      await components.deleteSession(sessionId);
      await state.forgetSession(sessionId);
    },
    main, ui, state, auth, ownerVault, desktop, secretary, conversations, memory, research, components, permissions, limits, live: !!options.live, available: !!provider,
    /** Which database answers: the local SQLite file or Postgres. */
    storage: typeof storage === "string" ? "sqlite" as const : storage.dialect,
    usage: async () => ({ mode: "observe" as const, windows: await usage?.snapshot() ?? [] }),
    voice,
    /** VOID_DEBUG_VOICE=1: the API logs each voice request in the server terminal. */
    voiceDebug: listening.debug,
    providerDashboard,
    /** Saves the caps and the switch of the paid models. undefined: no paid model is configured on this server. */
    async configurePaid(settings: PaidSettings): Promise<PaidUsage | undefined> {
      if (!paidBudget) return undefined;
      await paidBudget.configure(settings);
      return await paidUsage() ?? undefined;
    },
    async refreshProviderDashboard(): Promise<ProviderDashboard> {
      const dashboard = await providerDashboard();
      try { dashboard.paid = await paidUsage(); }
      catch { dashboard.paid = null; }
      await Promise.all(dashboard.providers.map(async (report) => {
        try { report.account = await account(report.provider); }
        catch { report.account = emptyAccount("unavailable", Date.now()); }
      }));
      return dashboard;
    },
    system(requested: Parameters<typeof resolveEffort>[0]): SystemInfo {
      const { effort } = governance.effortLimits(requested, limits);
      try {
        const models = routes(effort);
        return { mode, voice: voiceStatus, listening, available: !!provider, issue: provider ? null : "Configure OPENROUTER_API_KEY no servidor para usar o modo LIVE.",
          models, effort, demoCap: mode === "MOCK" ? options.maxCalls ?? null : null };
      } catch {
        return { mode, voice: voiceStatus, listening, available: false, issue: "A configuração dos modelos para este esforço é inválida ou inclui uma rota paga.",
          models: null, effort, demoCap: null };
      }
    },
    flush,
    async close() {
      if (purge) clearInterval(purge);
      await flush();
      await Promise.all([conversations.close(), memory.close(), research.close(), checkpoints.close(), usage?.close(),
        providerUsage.close(), components.close(), paidBudget?.close(), state.close(), auth.close(), ownerVault.close(), desktopStore.close(), secretaryStore.close()]);
      await owned?.close();
    },
  };
}

export type WebRuntime = ReturnType<typeof createWebRuntime>;
