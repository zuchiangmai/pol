export {
  redactAgentCommandResult,
  redactShellStreams,
} from "./agent-environment.ts";
export { ClientError, type ClientErrorKind } from "./client-error.ts";
export {
  BOOT_CLAIM_STALE_MS,
  type ComputerExecutionLease,
  EXECUTION_LEASE_MS,
  isAbandonedLifecycleClaim,
  isLiveSuspending,
} from "./computer-execution-lease.ts";
export {
  damageRecovery,
  failedProvision,
  failedReplacementState,
  needsWorkspaceRestore,
  provisionRollback,
} from "./computer-recovery.ts";
export {
  displayBotWorkspacePath,
  normalizeWorkspacePath,
  outsideWorkspaceHome,
  resolveBotUploadPath,
  resolveBotWorkspaceCwd,
  resolveBotWorkspacePath,
  teamBotWorkspaceDirectory,
  WorkspacePathError,
  workspaceCwd,
  workspacePath,
  workspaceRelativePath,
} from "./computer-support.ts";
export {
  fileHandlePath,
  InvalidHomeFileError,
  mkdirInDirectory,
  renameIntoDirectory,
} from "./file-handle-path.ts";
export {
  createStagingDirectory,
  isContained,
  LocalAgentHomeStore,
  newRevision,
  removeAgentHome,
  removeAgentHomeFolders,
  resolveAgentHomePath,
  STALE_STAGING_MS,
  type StagingDirectory,
} from "./home.ts";
export {
  batchesOf,
  isTeamBotFolderName,
  PORTABLE_TRANSFER_BATCH_BYTES,
  PortableFileBatcher,
  writePortableFilesInBatches,
} from "./portable-batcher.ts";
export {
  REDACTED_MARKER,
  redactedRanges,
  redactSecrets,
  redactSecretsAfter,
} from "./redact-secrets.ts";
export {
  coordinateValues,
  createIndexedMatcher,
  createSecretMatcher,
  protectedMatcher,
  type SecretMatcher,
} from "./secret-matcher.ts";
export { shellQuote } from "./shell-quote.ts";
export {
  type AdapterContext,
  type AdapterDescriptor,
  type AgentHomeStore,
  type ComputerMode,
  type ComputerRef,
  type ComputerState,
  type HomeExportOptions,
  type PortableFile,
  RELEASED_CONTROL,
  type SandboxKind,
  SandboxFileTooLargeError,
  type StreamedPortableFile,
  type WorkspaceExportLimits,
  WorkspaceTooLargeError,
} from "./types.ts";
export {
  CACHE_DIRECTORY_SIGNATURE,
  isInsideDirectorySet,
  isTaggedCacheDirectory,
  MAX_CACHE_DIRECTORY_TAG_BYTES,
  shouldSkipPortableWorkspaceFile,
  WORKSPACE_SAVE_LIMITS,
  workspaceSaveFindCommand,
  workspaceSaveLimits,
} from "./workspace-save-policy.ts";
export {
  ARCHIVE_TOLERATED_ERRORS,
  FIND_ENTRY_FORMAT,
  type FoundEntry,
  grepLineEndings,
  parseFindEntries,
  VANISHED_ENTRY_ERROR,
} from "./workspace-shell.ts";
