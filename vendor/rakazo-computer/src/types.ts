export type ComputerMode = "team" | "dedicated";

export interface ComputerRef {
  id: string;
  botId: string;
  kind: string;
  providerRef: string;
  fresh?: boolean | undefined;
}
