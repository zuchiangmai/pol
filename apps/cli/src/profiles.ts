// The profiles shipped with pol (ARCHITECTURE.md "Boot, bundles, and profiles"). The
// page profile is started by the device page (apps/web), with its module
// table; the device profile is the same tree without the page's rows, for
// what draws no page.

import type { Profile } from "@pol/boot";
import { bundle as base } from "@pol/bundle-base";
import { bundle as dev } from "@pol/bundle-dev";
import { bundle as device } from "@pol/bundle-device";
import { bundle as host } from "@pol/bundle-host";
import { healthBundle, bundle as page } from "@pol/bundle-page";

export const profiles = {
  host: { name: "host", kind: "host", layers: [base, host] },
  dev: { name: "dev", kind: "host", layers: [base, host, dev] },
  device: { name: "device", kind: "device", layers: [base, device] },
  page: { name: "page", kind: "page", layers: [base, device, page] },
  health: { name: "health", kind: "page", layers: [base, healthBundle] },
} as const satisfies Record<string, Profile>;

export type ProfileName = keyof typeof profiles;

export function isProfileName(name: string): name is ProfileName {
  return Object.hasOwn(profiles, name);
}
