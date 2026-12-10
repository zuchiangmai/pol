import { CommandService } from "./service.ts";

export {
  assertNoControlChars,
  CliUsageError,
  coerceJsonInput,
  extractGlobalFlags,
  type GlobalCliFlags,
  parseCommandFlags,
} from "./args.ts";
export {
  type CliConfig,
  type CliConfigKey,
  CONFIG_KEYS,
  CONFIG_SUBCOMMANDS,
  type ConfigCliIo,
  ConfigSecurityError,
  ConfigValidationError,
  isCliConfigKey,
  nonEmptyEnv,
  parseEnvBoolean,
  readCliConfig,
  resolveConfigDataDir,
  runConfigCli,
  setCliConfigValue,
  unsetCliConfigValue,
} from "./config-store.ts";
export {
  formatAppHelp,
  formatAppList,
  formatCommandHelp,
  formatDryRunHuman,
  formatHumanData,
  formatHumanError,
  formatMainHelp,
  formatTable,
} from "./format.ts";
export { normalizeForJson, stringifyJson } from "./json-codec.ts";
export {
  ASSISTANT_CREDENTIAL_TYPE,
  DAEMON_BROKER_TYPE,
  enforcePass,
  formatPassError,
  loadPassText,
  type PassStoreCheck,
  parsePass,
  passAllows,
  type ScopedPass,
} from "./pass.ts";
export {
  createPassCommands,
  DAEMON_BROKERS_FILE,
  type PassCommandDeps,
  type PassStoreLike,
  readDaemonBrokerGrants,
  type StoredDaemonBrokerGrant,
  verifyDaemonBrokerToken,
  writeDaemonBrokerGrants,
} from "./pass-ops.ts";
export { type CreatedApproval, consumeApprovalToken, createApprovalToken, type PendingApproval } from "./resume.ts";
export {
  CommandService,
  type CommandServiceConfig,
  type DispatchEnvOptions,
  defaultDataDir,
  hasMarketplaceStateOnDisk,
  missingAppOutcome,
  missingCommandOutcome,
  type ResolvedCityInfo,
  type RuntimeFlushResult,
  type RuntimeSyncResult,
  readSavedCity,
  resolveCityOption,
} from "./service.ts";
export {
  containsControlChar,
  parseCursorFlag,
  parseFieldsFlag,
  parseMaxItemsFlag,
  type ShapingMeta,
  type ShapingOptions,
  shapeOutputData,
} from "./shaping.ts";
export { suggestClosest } from "./suggest.ts";
export {
  extractPrivateScopeFromArgs,
  extractPrivateScopeFromOutput,
  isPrivateMeRecordType,
  McpSessionTaint,
  PRIVATE_PERSONAL_APPS,
} from "./taint.ts";
export type { AppCatalogMeta, AppGroup, AppSchemaEntry, CommandCatalog } from "./types.ts";

export default CommandService;
