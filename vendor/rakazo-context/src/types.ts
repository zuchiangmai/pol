export interface ConnectorTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
