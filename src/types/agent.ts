import type { AgentTask } from "./task.js";
import type { AgentInvocation } from "../runtime/AgentOperation.js";
import type { UiAction } from "../web/ui-contracts.js";
import type { ResearchReport } from "./research.js";

export type AgentStatus = "enabled" | "disabled";

export interface AgentOutput {
    content: string;
    action?: UiAction;
    /** What a researching specialist actually did and which sources it listed. */
    research?: ResearchReport;
}

export interface AgentDefinition {
    id: string;
    name: string;
    description: string;
    capabilities: string[];
    model?: { configKey: string; fallback: string };
}

export interface AgentIdentity {
    readonly definition: AgentDefinition;
}

export interface ExecutableAgent extends AgentIdentity {
    execute(task: AgentTask, context: AgentInvocation): Promise<AgentOutput>;
}
