// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407:
// consolidated pure types from @rakazo/contracts and @rakazo/adapter-kit for standalone vendor use.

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

export interface PortableFile {
  path: string;
  content: Uint8Array;
  executable?: boolean | undefined;
}

export interface StreamedPortableFile {
  path: string;
  body: AsyncIterable<Uint8Array>;
  executable?: boolean | undefined;
}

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

export interface AdapterContext {
  signal: AbortSignal;
  operationId?: string | undefined;
  traceId?: string | undefined;
  spaceId?: string | undefined;
  userId?: string | undefined;
  botId?: string | undefined;
  runId?: string | undefined;
}

export interface AdapterDescriptor<TCapabilities> {
  id: string;
  contractVersion: string;
  adapterVersion: string;
  capabilities: TCapabilities;
}

export interface HomeExportOptions {
  directory?: string | undefined;
  skipHidden?: boolean | undefined;
  maxFileBytes?: number | undefined;
  onOversizedFile?: ((sizeAtLeast: number) => void) | undefined;
}

export interface AgentHomeStore {
  describe(): AdapterDescriptor<{ revisions: boolean }>;
  readonly saveLimits?: WorkspaceExportLimits | undefined;
  checkout(botId: string, dest: string, context: AdapterContext): Promise<string>;
  commit(botId: string, src: string, context: AdapterContext): Promise<string>;
  restore(botId: string, revision: string, dest: string, context: AdapterContext): Promise<void>;
  exportHome(
    botId: string,
    context: AdapterContext,
    options?: HomeExportOptions,
  ): AsyncIterable<PortableFile>;
  readFile(
    botId: string,
    path: string,
    context: AdapterContext,
    options?: { maxBytes?: number | undefined },
  ): Promise<string>;
  writeFile(botId: string, path: string, content: string, context: AdapterContext): Promise<void>;
  list(
    botId: string,
    path: string,
    context: AdapterContext,
  ): Promise<Array<{ path: string; kind: "file" | "dir"; size: number }>>;
}

export class SandboxFileTooLargeError extends Error {
  readonly code = "SANDBOX_FILE_TOO_LARGE";
  readonly maxBytes: number;
  constructor(maxBytes: number, options?: { cause?: unknown }) {
    super(`computer file exceeds ${maxBytes} bytes`, options);
    this.name = "SandboxFileTooLargeError";
    this.maxBytes = maxBytes;
  }
}

export class WorkspaceTooLargeError extends Error {
  readonly code = "WORKSPACE_TOO_LARGE";
  readonly limit: "bytes" | "files";
  constructor(limit: "bytes" | "files") {
    super(
      limit === "bytes"
        ? "The computer's files are too large to save"
        : "The computer has too many files to save",
    );
    this.name = "WorkspaceTooLargeError";
    this.limit = limit;
  }
}

export const RELEASED_CONTROL = {
  controlHolder: "none",
  controlLeaseId: null,
  controlUserId: null,
  controlLeaseExpiresAt: null,
  controlBotId: null,
} as const;
