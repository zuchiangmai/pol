export interface ConnectorTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const DEFAULT_MODEL_MAX_TOKENS = 4_096;

export const LOCAL_PROVIDER_ID = "local";
