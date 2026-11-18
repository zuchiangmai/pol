// The profiles shipped with pol (ARCHITECTURE.md "组合包与 profile"). The
// device profile is started by the device page (apps/web), with its module table.

import type { Profile } from "@pol/boot";
import { bundle as base } from "@pol/bundle-base";
import { bundle as dev } from "@pol/bundle-dev";
import { bundle as device } from "@pol/bundle-device";
import { bundle as host } from "@pol/bundle-host";

export const profiles = {
  host: { name: "host", kind: "host", layers: [base, host] },
  dev: { name: "dev", kind: "host", layers: [base, host, dev] },
  device: { name: "device", kind: "device", layers: [base, device] },
} as const satisfies Record<string, Profile>;

export type ProfileName = keyof typeof profiles;

export function isProfileName(name: string): name is ProfileName {
  return Object.hasOwn(profiles, name);
}
