import type { Model, Source } from "@pol/app-kit";
import type { AgentCommands } from "./commands.ts";

export type AgentMode = "agent" | "ai" | "none";

export interface AgentEventItem {
  readonly seq: number;
  readonly kind: string;
  readonly at: number;
  readonly data: string;
}

export interface AgentPending {
  readonly callId: string;
  readonly tool: string;
  readonly input: string;
}

export interface AgentJobItem {
  readonly job: string;
  readonly state: string;
  readonly ask: string;
  readonly steps: number;
  readonly tokens: number;
  readonly model?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AgentActiveJob {
  readonly job: string;
  readonly state: string;
  readonly steps: number;
  readonly tokens: number;
  readonly model?: string;
  readonly text?: string;
  readonly error?: string;
  readonly pending?: AgentPending;
  readonly events: readonly AgentEventItem[];
}

export interface AgentSnapshot {
  readonly mode: AgentMode;
  readonly busy: boolean;
  readonly error?: string;
  readonly jobs: readonly AgentJobItem[];
  readonly active?: AgentActiveJob;
}

export interface AgentModel extends Model {
  readonly sources: {
    readonly state: Source<AgentSnapshot>;
  };
  readonly commands: AgentCommands;
  refresh(): Promise<void>;
  open(jobId: string): Promise<void>;
  clearActive(): void;
  start(ask: string, options?: { readonly sandbox?: boolean }): Promise<string | undefined>;
  approve(callId: string, allow: boolean, input?: string): Promise<void>;
  say(text: string): Promise<void>;
  stop(): Promise<void>;
}

declare module "cordis" {
  interface Context {
    "model.agent": AgentModel;
  }
}
