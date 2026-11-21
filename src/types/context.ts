import type { ModelRoute, ModelRoutes } from "./model.js";

/** Model calls the current turn may still make. A specialist with its own loop draws its extra calls from it. */
export interface TurnCalls {
    readonly remaining: number;
    /** Takes one call unless that would leave fewer than `reserve` calls. */
    take(reserve?: number): boolean;
}

export interface AgentContext {
    executionId: string
    permissions: ReadonlySet<string>
    budgetLimit: number
    signal: AbortSignal
    metadata: Record<string, unknown>
    modelRoute?: ModelRoute
    modelRoutes?: ModelRoutes
    sessionId?: string
    /** The conversation's call budget, when the specialist runs inside a tool-calling turn. */
    calls?: TurnCalls
    /** Short status line for the interface while a specialist works ("Lendo exemplo.com…"). */
    onStatus?: (text: string) => void
}
