import { cell } from "@pol/app-kit/source";
import { domain } from "@pol/locale/words";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { noGarden, type PersonFace, PersonPage, personAt } from "./person.tsx";

export const inject = ["slots", "layout"];

const KEY = "garden.person";

declare module "../../../ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "garden.reader": { kind: "list"; scope: "root"; owner: { readonly sub: string } };
  }
}

export function apply(ctx: Context): void {
  const tOs = domain("os");
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  const readers = cell(false);
  const readersNow = (): void => readers.set(ctx.slots.entriesOfSlot("garden.reader").length > 0);
  ctx.effect(() => ctx.slots.subscribe("garden.reader", readersNow), "garden.readers");
  readersNow();

  const face: PersonFace = {
    hooks: { words, readers },
    backLabel: () => tOs("返回桌面"),
    none: (name) => noGarden(name, tOs("未找到花园"), { label: tOs("返回桌面"), go: () => ctx.layout.go("/") }),
    report: (err) => ctx.logger("garden").warn(err),
  };
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      {
        name: "main",
        key: KEY,
        locale: "pol-shell",
        children: { "garden.reader": { kind: "list", scope: "root" } },
        inject: () => face,
      },
      PersonPage,
    ),
  );
  ctx.layout.page({
    key: KEY,
    prefixes: ["/@"],
    title: (path) => `@${personAt(path.slice(2)).name}`,
    wide: true,
  });
}
