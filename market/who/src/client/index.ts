import { cell, type Source } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { WhoBoard, WhoModel, WhoPlaces } from "../model.ts";
import { type People, type Space, type WhoFace, WhoPage } from "./page.tsx";
import { whoStore } from "./store.ts";

export const inject = ["slots", "model.who"];

const PLACES: { readonly [K in keyof WhoPlaces]: { readonly kind: "list"; readonly scope: "root" } } = {
  "who.page": { kind: "list", scope: "root" },
  "who.hosted": { kind: "list", scope: "root" },
};

interface GardenFace {
  of(did: string): Promise<{ readonly used: number; readonly quota: number }>;
}

const ASKING = 4;

function spacesOf(ctx: Context, board: Source<WhoBoard>): Source<ReadonlyMap<string, Space>> {
  const spaces = cell<ReadonlyMap<string, Space>>(new Map());
  const asked = new Set<string>();
  const waiting: string[] = [];
  let running = 0;
  const next = (): void => {
    const garden = ctx.get("garden", false) as GardenFace | undefined;
    while (garden && running < ASKING && waiting.length > 0) {
      const did = waiting.shift() as string;
      running += 1;
      garden
        .of(did)
        .then(
          ({ used, quota }) => spaces.set(new Map([...spaces.getSnapshot(), [did, { used, quota }]])),
          () => undefined,
        )
        .finally(() => {
          running -= 1;
          next();
        });
    }
  };
  const ask = (): void => {
    const b = board.getSnapshot();
    for (const did of [...b.residents.map((r) => r.did), ...b.guests.map((g) => g.did), ...b.old.map((o) => o.did)]) {
      if (asked.has(did)) continue;
      asked.add(did);
      waiting.push(did);
    }
    next();
  };
  ctx.effect(() => board.subscribe(ask), "who.spaces");
  ask();
  return spaces;
}

export function apply(ctx: Context): void {
  const model: WhoModel = ctx["model.who"];
  const actions = withSaid(
    {
      issue: model.issue,
      codeOf: model.codeOf,
      linkOf: model.linkOf,
      assign: model.assign,
      withdraw: model.withdraw,
      revokeGarden: model.revokeGarden,
    },
    "who",
  );
  const nameService = (): NameService | undefined => ctx.get("names", false) as NameService | undefined;
  const namesNow = (): People => ({
    of: (did) => nameService()?.of(did) ?? shortName(did),
    avatar: (did) => nameService()?.avatar(did),
  });
  const names = cell<People>(namesNow());
  ctx.on("names/changed", () => names.set(namesNow()));
  const face: WhoFace = {
    hooks: { board: model.sources.board, names, spaces: spacesOf(ctx, model.sources.board) },
    ...actions,
    origin: () => globalThis.location?.origin ?? "",
    async copy(text) {
      try {
        await globalThis.navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  };
  const store = whoStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "who", locale: "who", store, children: PLACES, inject: () => face }, WhoPage),
  );
}
