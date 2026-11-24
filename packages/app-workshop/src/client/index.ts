// 工坊's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry, the words,
// the layout and the workshop's model (model.workshop, which the workshop's
// row provides itself, ../index.ts). It registers the workshop's addresses
// with the layout and its page in `main` under the key "workshop", and puts
// 大使馆's 本城的应用 into the place 大使馆 leaves for it (embassy.apps). When
// the workshop's row unloads, the model goes, this plugin stops, and all of it
// with it.
//
// Two things the page does besides drawing are here, where the layout is: the
// listings are read again when the page is opened (the model's open), and the
// workshop opened from the address of an app that is not here (the page that
// says it is missing, 前往工坊) goes back there once that app is installed.

import { withSaid } from "@pol/ui/helpers";
import type { T } from "@pol/locale/words";
import type { Context } from "cordis";
import { addressOf, BASE, cameForApp, inWorkshop, KEY } from "./address.ts";
import { CityApps, type CityAppsFace } from "./city-apps.tsx";
import { type WorkshopFace, WorkshopPage } from "./page.tsx";
import type { Say } from "./words.tsx";

export const inject = ["slots", "locale", "layout", "model.workshop"];

/**
 * The registry as the workshop reaches the place embassy.apps through it. 大使馆's interface plugin declares the
 * place when it registers (market/embassy client/index.ts); dsh's SlotMap is merged into only from @pol/ui, so it
 * does not name the place, and this one registration is not checked against it (city-apps.tsx writes its props
 * out, as 大使馆's model.ts EmbassyPlaces says them).
 */
interface Loose {
  inject(slot: string, callback: () => () => void): () => void;
  register(options: { name: string; id: string; locale: string; inject: () => CityAppsFace }, component: typeof CityApps): () => void;
}

export function apply(ctx: Context): void {
  const model = ctx["model.workshop"];
  const { layout } = ctx;
  // dsh binds one domain's words to an entry (`t`, pol-workshop here); the workshop says V0.2's sentences in
  // V0.2's domains too, so their translations apply: the page binds those as it draws.
  const say: Say = (domain) => ctx.locale.bind(domain) as T;
  // What an action throws is in source words; it reaches the page in the person's.
  const actions = withSaid(
    {
      visit: model.visit,
      install: model.install,
      uninstall: model.uninstall,
      setEnabled: model.setEnabled,
      update: model.update,
      setDefault: model.setDefault,
      setDown: model.setDown,
    },
    "app-workshop",
  );

  layout.page({ key: KEY, exact: [BASE], prefixes: [`${BASE}/`], title: () => say("kiln")("工坊"), wide: true });
  const move = (path: string): void => layout.go(addressOf(path));
  const back = (lists: readonly string[]): void => {
    const from = layout.panelInfo.getSnapshot().from;
    const came = from === undefined ? undefined : inWorkshop(from);
    if (came !== undefined && lists.includes(came)) layout.back();
    else move(lists[0] ?? "");
  };
  const face = (): WorkshopFace => ({
    hooks: { ...model.sources, at: layout.panelInfo },
    say,
    move,
    back,
    visit: actions.visit,
    install: actions.install,
    uninstall: actions.uninstall,
    setEnabled: actions.setEnabled,
    update: actions.update,
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: KEY, locale: "pol-workshop", inject: face }, WorkshopPage));

  const loose = ctx.slots as unknown as Loose;
  loose.inject("embassy.apps", () =>
    loose.register(
      {
        name: "embassy.apps",
        id: "workshop",
        locale: "pol-embassy",
        inject: () => ({ hooks: { market: model.sources.market }, say, setDefault: actions.setDefault, setDown: actions.setDown }),
      },
      CityApps,
    ),
  );

  // Each move to the workshop: the listings are read again when the last reading is a while old. One made from the
  // address of one of V0.2's apps that is not here waits for that app, and goes back there once it is installed.
  const has = (name: string): boolean => model.sources.device.getSnapshot().apps.some((a) => a.name === name);
  const v02AppAt = (address: string): string | undefined => {
    const lead = layout.lead(address);
    return lead.kind === "app" ? lead.name : undefined;
  };
  let seen = -1;
  let wanted: { readonly name: string; readonly move: number } | undefined;
  const arrive = (): void => {
    const at = layout.panelInfo.getSnapshot();
    if (at.move === seen) return;
    seen = at.move;
    const here = inWorkshop(at.path) !== undefined;
    const name = here ? cameForApp(at.from, v02AppAt, has) : undefined;
    wanted = name === undefined ? undefined : { name, move: at.move };
    if (here) void model.open();
  };
  ctx.effect(() => layout.panelInfo.subscribe(arrive), "workshop.arrive");
  arrive();
  ctx.effect(
    () =>
      model.sources.device.subscribe(() => {
        if (wanted === undefined || !has(wanted.name) || layout.panelInfo.getSnapshot().move !== wanted.move) return;
        wanted = undefined;
        layout.back();
      }),
    "workshop.came-for",
  );
}
