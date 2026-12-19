import { isGeneratedWindow, type GeneratedWindow, type RenderRequest } from "./render-contracts.ts";
import { isDisplay, isLegacyDisplay, toDisplay, type Display, type LegacyDisplay } from "./display-catalog.ts";

export type { Cell } from "./display-catalog.ts";

export const panelRegistry = {
  settings: "Configurações",
  usage: "Uso e limites",
  sessions: "Sessões",
  operations: "Operações",
  memory: "Memória",
  research: "Pesquisas",
  display: "Visualização",
  generated: "Componente",
} as const;

export type PanelId = keyof typeof panelRegistry;
export type BuiltinWindow = Exclude<PanelId, "display" | "generated">;
/** closeWindow also takes "current": whatever panel is open, which only the browser knows. */
export type WindowToolCall =
  | { name: "ui.openWindow"; arguments: { component: BuiltinWindow } }
  | { name: "ui.closeWindow"; arguments: { component: BuiltinWindow | "current" } };

export type LayoutToolCall =
  | { name: "ui.switchMode"; arguments: { mode: UiMode } }
  | { name: "ui.resetLayout"; arguments: Record<string, never> };
/** Ends continuous listening: the browser goes back to waiting for the wake word. The model decides when, by meaning. */
export type VoiceToolCall = { name: "ui.voiceSleep"; arguments: Record<string, never> };
export type LocalUiToolCall = WindowToolCall | LayoutToolCall | VoiceToolCall;

export interface RenderToolCall {
  name: "ui.render";
  arguments: RenderRequest;
}

export type UiMode = "focus" | "workspace";
/** What the host draws: DisplaySchema v2 (display-catalog.ts). */
export type DisplaySchema = Display;
/** What the host accepts on the way in: v2, or the first schema, upgraded when it is applied (old events and saved artifacts). */
export type DisplayInput = Display | LegacyDisplay;

export type UiAction =
  | { type: "switch_mode"; mode: UiMode }
  | { type: "open_panel" | "close_panel"; panel: PanelId }
  | { type: "update_panel"; panel: "display"; schema: DisplayInput }
  | { type: "open_component"; window: GeneratedWindow }
  | { type: "close_current" }
  | { type: "reset_layout" }
  /** Not a layout change: the microphone stops sending without the wake word once the farewell has been spoken. */
  | { type: "voice_sleep" };

export interface UiEvent { turnId: string; action: UiAction }
export interface UiLayout { mode: UiMode; panel: PanelId | null; display: DisplaySchema | null; generated: GeneratedWindow | null }

export const initialLayout: UiLayout = { mode: "focus", panel: null, display: null, generated: null };

export function applyUiAction(layout: UiLayout, action: UiAction): UiLayout {
  switch (action.type) {
    case "switch_mode": return { ...layout, mode: action.mode, panel: null };
    case "open_panel": return { ...layout, panel: action.panel };
    case "close_panel": return layout.panel === action.panel ? { ...layout, panel: null } : layout;
    case "close_current": return { ...layout, panel: null };
    case "update_panel": return { ...layout, panel: "display", display: toDisplay(action.schema) ?? null };
    case "open_component": return { ...layout, panel: "generated", generated: action.window };
    case "reset_layout": return initialLayout;
    case "voice_sleep": return layout;
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const keys = (value: Record<string, unknown>, ...allowed: string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));
export function isDisplaySchema(value: unknown): value is DisplayInput {
  return isLegacyDisplay(value) || isDisplay(value);
}

function isPanel(value: unknown): value is PanelId {
  return typeof value === "string" && Object.hasOwn(panelRegistry, value);
}

export function isWindowToolCall(value: unknown): value is WindowToolCall {
  if (!record(value) || !keys(value, "name", "arguments") ||
      (value.name !== "ui.openWindow" && value.name !== "ui.closeWindow")) return false;
  const args = value.arguments;
  if (!record(args) || !keys(args, "component")) return false;
  if (args.component === "current") return value.name === "ui.closeWindow";
  return isPanel(args.component) && args.component !== "display" && args.component !== "generated";
}

export function isLocalUiToolCall(value: unknown): value is LocalUiToolCall {
  if (isWindowToolCall(value)) return true;
  if (!record(value) || !keys(value, "name", "arguments") || !record(value.arguments)) return false;
  if (value.name === "ui.resetLayout" || value.name === "ui.voiceSleep") return keys(value.arguments);
  return value.name === "ui.switchMode" && keys(value.arguments, "mode") &&
    (value.arguments.mode === "focus" || value.arguments.mode === "workspace");
}

export function isRenderToolCall(value: unknown): value is RenderToolCall {
  if (!record(value) || !keys(value, "name", "arguments") || value.name !== "ui.render") return false;
  const args = value.arguments;
  return record(args) && keys(args, "brief", "key", "display", "revise") &&
    typeof args.brief === "string" && !!args.brief.trim() && args.brief.length <= 6_000 &&
    (args.key === undefined || (typeof args.key === "string" && /^[a-z0-9-]{1,64}$/.test(args.key))) &&
    (args.display === undefined || isDisplaySchema(args.display)) &&
    (args.revise === undefined || typeof args.revise === "boolean");
}

export function isUiAction(value: unknown): value is UiAction {
  if (!record(value)) return false;
  switch (value.type) {
    case "reset_layout":
    case "voice_sleep":
    case "close_current": return keys(value, "type");
    case "switch_mode": return keys(value, "type", "mode") && (value.mode === "focus" || value.mode === "workspace");
    case "open_panel":
    case "close_panel": return keys(value, "type", "panel") && isPanel(value.panel);
    case "update_panel": return keys(value, "type", "panel", "schema") &&
      value.panel === "display" && isDisplaySchema(value.schema);
    case "open_component": return keys(value, "type", "window") && isGeneratedWindow(value.window);
    default: return false;
  }
}

export function isUiEvent(value: unknown): value is UiEvent {
  return record(value) && keys(value, "turnId", "action") &&
    typeof value.turnId === "string" && isUiAction(value.action);
}
