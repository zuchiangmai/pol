import type { Profile } from "@pol/boot";
import { bundle as base } from "@pol/bundle-base";
import { bundle as dev } from "@pol/bundle-dev";
import { bundle as device } from "@pol/bundle-device";
import { bundle as host } from "@pol/bundle-host";
import { healthBundle, bundle as page } from "@pol/bundle-page";
import { cliDeviceLayer, mcpLayer } from "./cli-layers.ts";

export { cliDeviceLayer, mcpLayer };

export const profiles = {
  host: { name: "host", kind: "host", layers: [base, host] },
  dev: { name: "dev", kind: "host", layers: [base, host, dev] },
  device: { name: "device", kind: "device", layers: [base, device] },
  page: { name: "page", kind: "page", layers: [base, device, page] },
  health: { name: "health", kind: "page", layers: [base, healthBundle] },
  cli: { name: "cli", kind: "device", layers: [base, cliDeviceLayer] },
  mcp: { name: "mcp", kind: "device", layers: [base, cliDeviceLayer, mcpLayer] },
} as const satisfies Record<string, Profile>;

export type ProfileName = keyof typeof profiles;

export function isProfileName(name: string): name is ProfileName {
  return Object.hasOwn(profiles, name);
}
