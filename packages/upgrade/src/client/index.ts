import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { GUIDE } from "../guide.ts";
import type { GuideFace } from "./guide.tsx";
import { createUpgradeWords } from "./words.ts";

export const inject = ["slots", "layout", "model.upgrade"];

const KEY_PATH = "/upgrade/key";

const isKeyPath = (path: string): boolean => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path) === KEY_PATH;

export async function apply(ctx: Context): Promise<void> {
  const { UpgradePage } = await import("./guide.tsx");
  if (!ctx.fiber.uid) return;
  const model = ctx["model.upgrade"];
  const actions = withSaid({ readKey: model.readKey, begin: model.begin, setName: model.setName }, GUIDE);
  const words = createUpgradeWords();
  const face = (): GuideFace => ({
    hooks: { guide: model.sources.guide },
    words,
    readKey: actions.readKey,
    begin: actions.begin,
    checkName: model.checkName,
    setName: actions.setName,
    enter: () => {
      const identity = ctx.get("uiIdentity") as { enter?(address?: string): void } | undefined;
      if (identity?.enter) identity.enter("/");
      else ctx.layout.go("/");
    },
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: GUIDE, locale: "pol-upgrade", inject: face }, UpgradePage));
  ctx.layout.page({
    key: GUIDE,
    exact: ["/upgrade", KEY_PATH],
    title: (path) => (isKeyPath(path) ? words.kernel("登录") : words["pol-identity"]("升级你的身份")),
    wide: true,
    draws: (at) => [{ key: GUIDE, sub: isKeyPath(at.path) ? "key" : "" }],
  });
}
