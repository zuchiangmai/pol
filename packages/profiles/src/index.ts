import type { Profile } from "@pol/boot";
import { bundle as base } from "@pol/bundle-base";
import { cliDeviceOverlay, cliLayer, daemonLayer, mcpLayer } from "@pol/bundle-cli";
import { bundle as dev } from "@pol/bundle-dev";
import { bundle as device } from "@pol/bundle-device";
import { bundle as host } from "@pol/bundle-host";
import { healthBundle, bundle as page } from "@pol/bundle-page";

export const profiles = {
  host: { name: "host", kind: "host", runtime: "node", layers: [base, host] },
  dev: { name: "dev", kind: "host", runtime: "node", layers: [base, host, dev] },
  device: { name: "device", kind: "device", runtime: "browser", layers: [base, device] },
  page: { name: "page", kind: "device", runtime: "browser", layers: [base, device, page] },
  health: { name: "health", kind: "device", runtime: "browser", layers: [base, healthBundle] },
  cli: { name: "cli", kind: "device", runtime: "node", layers: [base, device, cliDeviceOverlay, cliLayer] },
  mcp: { name: "mcp", kind: "device", runtime: "node", layers: [base, device, cliDeviceOverlay, mcpLayer] },
  daemon: { name: "daemon", kind: "device", runtime: "node", layers: [base, device, cliDeviceOverlay, daemonLayer] },
} as const satisfies Record<string, Profile>;

export type ProfileName = keyof typeof profiles;

export function isProfileName(name: string): name is ProfileName {
  return Object.hasOwn(profiles, name);
}
