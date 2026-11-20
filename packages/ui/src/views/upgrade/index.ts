// 升级你的身份: the upgrade from V0.2 (packages/upgrade). The view is in the
// plugin's own package, @pol/upgrade/client; this entry only says where it is,
// so the React layer loads it the first time the upgrade row shows its model
// (ctx.views.show("upgrade", …)). The shell draws it at /upgrade.
//
// The view is strict code of another package, so this one file is checked with
// the repository's strict settings (the root tsconfig.json names it), not with
// the settings V0.2's views are held to.

import type { Views } from "../types.ts";

export const views: Views = {
  upgrade: { load: async () => (await import("@pol/upgrade/client")).UpgradeGuide },
};
