// @pol/upgrade/client: the upgrade's interface plugin, as DeepSeek Harness
// writes one (its ui-slots README): a plain Cordis plugin that injects the slot
// registry, the layout and the guide the device row provides (model.upgrade,
// ../guide.ts). It registers the guide's page in `main` under the row's name,
// upgrade, and the page's two addresses with the layout: /upgrade, and
// /upgrade/key for an old recovery key (the page's `sub`). The guide is
// provided once the shell asks the row for its steps; when the row unloads the
// model goes, this plugin stops, and the page and its addresses with it.

import { cell } from "@pol/app-kit/source";
import { withSaid } from "@pol/ui/helpers";
import { domain } from "@pol/locale/words";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { GUIDE } from "../guide.ts";
import { type GuideFace, UpgradePage } from "./guide.tsx";

export const inject = ["slots", "layout", "model.upgrade"];

/** The guide's page for an old recovery key; the guide itself is at /upgrade. */
const KEY_PATH = "/upgrade/key";

/** Whether `path` is the page for an old recovery key, with or without a slash at the end. */
const isKeyPath = (path: string): boolean => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path) === KEY_PATH;

export function apply(ctx: Context): void {
  const model = ctx["model.upgrade"];
  // What an action throws is in source words; it reaches the page in the person's.
  const actions = withSaid({ readKey: model.readKey, begin: model.begin, setName: model.setName }, GUIDE);
  // The words' revision: the page is drawn afresh in new words (UpgradePage).
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  const face = (): GuideFace => ({
    hooks: { guide: model.sources.guide, words },
    readKey: actions.readKey,
    begin: actions.begin,
    checkName: model.checkName,
    setName: actions.setName,
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: GUIDE, inject: face }, UpgradePage));
  // Exact addresses: one under them that is neither of the two leads nowhere. The tab says 升级你的身份, or 登录 on
  // the key's page, in the words the shell said them in before (pol-identity, kernel), so their translations apply.
  const tIdentity = domain("pol-identity");
  const tKernel = domain("kernel");
  ctx.layout.page({
    key: GUIDE,
    exact: ["/upgrade", KEY_PATH],
    title: (path) => (isKeyPath(path) ? tKernel("登录") : tIdentity("升级你的身份")),
    wide: true,
    draws: (at) => [{ key: GUIDE, sub: isKeyPath(at.path) ? "key" : "" }],
  });
}
