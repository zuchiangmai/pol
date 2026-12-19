export interface CacheCapabilities {
  retentionMs?: number | undefined;
  minimumTokens?: number | undefined;
  scope: "account" | "connection";
  retentionMode?: "none" | "short" | "long" | undefined;
  inputCostPerMillion?: number | undefined;
  readCostPerMillion?: number | undefined;
  writeCostPerMillion?: number | undefined;
}

export interface ConnectorTool {
  name: string;
  deferred?: boolean | undefined;
  providerName?: string | undefined;
  previousName?: string | undefined;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly?: boolean | undefined;
  toolDiscovery?: boolean | undefined;
  explicitApproval?: boolean | undefined;
  label?: string | undefined;
}

export const DEFAULT_MODEL_MAX_TOKENS = 4_096;

export const LOCAL_PROVIDER_ID = "local";

export const LOCAL_PROMPT_CACHE_ENV = "RAKAZO_LOCAL_PROMPT_CACHE";

export function promptCacheDeclaredOff(
  providerId: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    providerId === LOCAL_PROVIDER_ID && env[LOCAL_PROMPT_CACHE_ENV]?.trim().toLowerCase() === "off"
  );
}
