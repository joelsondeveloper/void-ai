import type { UiAction } from "../web/ui-contracts.js";
import type { ExecutionFailure } from "./failure.js";
import type { ResearchReport } from "./research.js";

export type TaskStatus = "running" | "pending" | "completed" | "failed" | "cancelled";
type resultStatus = "completed" | "failed";

export interface AgentTask {
    id: string;
    agentId: string;
    objective: string;
    requiredCapability?: string;
    status: TaskStatus;
    createdAt: Date;
    updatedAt: Date;
}

export interface AgentResult {
    id: string;
    taskId: string;
    agentId: string;
    result: unknown;
    action?: UiAction;
    research?: ResearchReport;
    status: resultStatus;
    error?: string;
    failure?: ExecutionFailure;
    createdAt: Date;
    updatedAt: Date;
}
