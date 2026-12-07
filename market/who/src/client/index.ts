import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { WhoModel, WhoPlaces } from "../model.ts";
import { type WhoFace, WhoPage } from "./page.tsx";
import { whoStore } from "./store.ts";

export const inject = ["slots", "model.who"];

const PLACES: { readonly [K in keyof WhoPlaces]: { readonly kind: "list"; readonly scope: "root" } } = {
  "who.page": { kind: "list", scope: "root" },
  "who.hosted": { kind: "list", scope: "root" },
};

export function apply(ctx: Context): void {
  const model: WhoModel = ctx["model.who"];
  const cmds = bindCommands(model.commands, "who");
  const face: WhoFace = {
    hooks: model.sources,
    issue: (name, until) => cmds.issue({ name, until }),
    link: (seat) => cmds.link({ seat }),
    assign: (seat, person) => cmds.assign({ seat, person }),
    withdraw: (seat) => cmds.withdraw({ seat }),
    revokeGarden: (person, reason) => cmds.revokeGarden(reason === undefined ? { person } : { person, reason }),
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
