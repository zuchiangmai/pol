export type ComputerMode = "team" | "dedicated";

export type ComputerState =
  | "stopped"
  | "booting"
  | "running"
  | "suspending"
  | "suspended"
  | "quarantined"
  | "error";

export type SandboxKind = string;

export interface WorkspaceExportLimits {
  maxBytes: number;
  maxFiles: number;
}

export interface ComputerRef {
  id: string;
  botId: string;
  kind: SandboxKind;
  providerRef: string;
  fresh?: boolean | undefined;
  started?: boolean | undefined;
  ownConnection?: boolean | undefined;
}

export const RELEASED_CONTROL = {
  controlHolder: "none",
  controlLeaseId: null,
  controlUserId: null,
  controlLeaseExpiresAt: null,
  controlBotId: null,
} as const;
