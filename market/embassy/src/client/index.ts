// 大使馆's interface plugin, as DeepSeek Harness writes one: it injects the
// slot registry and the model the door provides for the app, and registers
// the app's page under its name in `main`, declaring the two places it leaves
// for other apps (model.ts EmbassyPlaces). What touches the browser is here,
// not in a component (dsh's interface adapter; zumind 0160): what people are
// called and whether the browser is online, as sources; the page's public
// address, sharing and copying a link, saving the residents as a file, making
// the city's logo small, V0.2's viewfinder for scanning, opening a scanned
// link, the page's keys. When the app unloads, the model goes, this plugin
// stops, and the page and its places with it.

import { cell } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/device";
import { withSaid } from "@pol/ui/helpers";
import { lens } from "@pol/ui/qr";
import type { Context } from "cordis";
import type { ReactNode } from "react";
import type { EmbassyPlaces } from "../model.ts";
import type { EmbassyFace, EmbassyProps, Names } from "./face.ts";
import { shrink } from "./lib/image.ts";
import { openLink, publicOrigin, shownHost } from "./lib/site.ts";
import { EmbassyPage } from "./page.tsx";

export const inject = ["slots", "model.embassy"];

/** The places the page declares as it registers: each a list on the root's scope. */
const PLACES: { readonly [K in keyof EmbassyPlaces]: { readonly kind: "list"; readonly scope: "root" } } = {
  "embassy.today": { kind: "list", scope: "root" },
  "embassy.apps": { kind: "list", scope: "root" },
};

/**
 * dsh's registry as this plugin meets `main`. The page declares its places when it registers (`children`), and their
 * names are 大使馆's (model.ts EmbassyPlaces); dsh's SlotMap can be merged into only from @pol/ui, so the registration
 * with its places is named here.
 */
interface Main {
  inject(slot: "main", callback: () => () => void): () => void;
  register(
    options: {
      readonly name: "main";
      readonly key: string;
      readonly locale: string;
      readonly inject: () => EmbassyFace;
      readonly children: typeof PLACES;
    },
    component: (props: EmbassyProps) => ReactNode,
  ): () => void;
}

export function apply(ctx: Context): void {
  const model = ctx["model.embassy"];
  // What an action throws is in source words (app-kit refusal); it reaches the page in the person's.
  const actions = withSaid(
    {
      invite: model.invite,
      codeOf: model.codeOf,
      revoke: model.revoke,
      admit: model.admit,
      appoint: model.appoint,
      vote: model.vote,
      resign: model.resign,
      edit: model.edit,
      setAdmit: model.setAdmit,
      logo: model.logo,
      setOpen: model.setOpen,
      setKey: model.setKey,
      probeKey: model.probeKey,
      decline: model.decline,
      seat: model.seat,
      object: model.object,
      rename: model.rename,
      rekey: model.rekey,
      visa: model.visa,
      // A picture the browser cannot read is said in the person's words too.
      shrink: async (file: File): Promise<string> => (await shrink(file, { max: 256, bytes: 120_000, type: "image/webp" })).src,
    },
    "embassy",
  );

  const nameService = (): NameService | undefined => ctx.get("names", false) as NameService | undefined;
  const namesNow = (): Names => ({ of: (did) => nameService()?.of(did) ?? shortName(did) });
  const names = cell<Names>(namesNow());
  ctx.on("names/changed", () => names.set(namesNow()));

  const online = cell(globalThis.navigator?.onLine !== false);
  ctx.effect(() => {
    const heard = (): void => online.set(globalThis.navigator?.onLine !== false);
    globalThis.addEventListener?.("online", heard);
    globalThis.addEventListener?.("offline", heard);
    return () => {
      globalThis.removeEventListener?.("online", heard);
      globalThis.removeEventListener?.("offline", heard);
    };
  }, "embassy.online");

  const probing = cell<ReadonlySet<string>>(new Set());
  const face: EmbassyFace = {
    hooks: { embassy: model.sources.embassy, names, online, probing },
    ...actions,
    async probeKey(kind) {
      probing.set(new Set([...probing.getSnapshot(), kind]));
      try {
        await actions.probeKey(kind);
      } finally {
        probing.set(new Set([...probing.getSnapshot()].filter((k) => k !== kind)));
      }
    },
    origin: publicOrigin,
    host: shownHost,
    canShare: typeof globalThis.navigator?.share === "function",
    async share(title, url) {
      try {
        await navigator.share({ title, url });
      } catch {
        /* cancelled */
      }
    },
    async copy(text) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
    download(name, text, type) {
      const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
    lens: (box, onHit) => lens(box, onHit),
    openLink,
    keys(heard) {
      globalThis.addEventListener("keydown", heard);
      return () => globalThis.removeEventListener("keydown", heard);
    },
  };
  const slots = ctx.slots as unknown as Main;
  slots.inject("main", () =>
    slots.register({ name: "main", key: "embassy", locale: "embassy", inject: () => face, children: PLACES }, EmbassyPage),
  );
}
