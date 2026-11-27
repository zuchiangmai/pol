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
import type { NameService } from "@pol/names";
import { lens } from "@pol/qr";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { EmbassyPlaces } from "../model.ts";
import type { EmbassyFace, Names } from "./face.ts";
import { squareLogo } from "./lib/image.ts";
import { openLink, publicOrigin, shownHost } from "./lib/site.ts";
import { EmbassyPage } from "./page.tsx";
import { embassyStore } from "./store.ts";

export const inject = ["slots", "model.embassy"];

/** The places the page declares as it registers: each a list on the root's scope. */
const PLACES: { readonly [K in keyof EmbassyPlaces]: { readonly kind: "list"; readonly scope: "root" } } = {
  "embassy.today": { kind: "list", scope: "root" },
  "embassy.apps": { kind: "list", scope: "root" },
};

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
      setClosed: model.setClosed,
      setKey: model.setKey,
      probeKey: model.probeKey,
      setAppKeys: model.setAppKeys,
      setService: model.setService,
      decline: model.decline,
      seat: model.seat,
      object: model.object,
      rename: model.rename,
      rekey: model.rekey,
      visa: model.visa,
      // The logo is kept as a square PNG, so that it is also the site's icon (zumind 0180). A picture the browser
      // cannot read is said in the person's words too.
      shrink: (file: File): Promise<string> => squareLogo(file),
    },
    "embassy",
  );

  const nameService = (): NameService | undefined => ctx.get("names", false) as NameService | undefined;
  const gardenSpaces = (): { of(did: string): Promise<{ readonly name: string | null }> } | undefined =>
    ctx.get("garden", false) as { of(did: string): Promise<{ readonly name: string | null }> } | undefined;
  const handles = new Map<string, string | null>();
  let handleRound = 0;
  const lookUpHandle = (did: string, round: number): void => {
    const garden = gardenSpaces();
    if (!garden) return;
    garden.of(did).then(
      (space) => {
        const next = space.name ?? null;
        if (round !== handleRound || handles.get(did) === next) return;
        handles.set(did, next);
        names.set(namesNow());
      },
      () => undefined,
    );
  };
  const namesNow = (): Names => ({
    of: (did) => nameService()?.of(did) ?? shortName(did),
    handle(did) {
      if (did === "") return undefined;
      if (!handles.has(did)) {
        handles.set(did, null);
        lookUpHandle(did, handleRound);
      }
      return handles.get(did) ?? undefined;
    },
  });
  const names = cell<Names>(namesNow());
  ctx.on("names/changed", () => {
    handleRound += 1;
    for (const did of handles.keys()) lookUpHandle(did, handleRound);
    names.set(namesNow());
  });

  const probing = cell<ReadonlySet<string>>(new Set());
  const switching = cell<ReadonlySet<string>>(new Set());
  const face: EmbassyFace = {
    hooks: { embassy: model.sources.embassy, names, probing, switching },
    ...actions,
    async setService(id, on) {
      switching.set(new Set([...switching.getSnapshot(), id]));
      try {
        await actions.setService(id, on);
      } finally {
        switching.set(new Set([...switching.getSnapshot()].filter((k) => k !== id)));
      }
    },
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
  const store = embassyStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "embassy", locale: "embassy", store, inject: () => face, children: PLACES }, EmbassyPage),
  );
}
