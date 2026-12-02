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

const PLACES: { readonly [K in keyof EmbassyPlaces]: { readonly kind: "list"; readonly scope: "root" } } = {
  "embassy.today": { kind: "list", scope: "root" },
  "embassy.apps": { kind: "list", scope: "root" },
};

export function apply(ctx: Context): void {
  const model = ctx["model.embassy"];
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
      const fromNames = nameService()?.handle(did);
      if (fromNames !== undefined) return fromNames;
      if (!handles.has(did)) {
        handles.set(did, null);
        lookUpHandle(did, handleRound);
      }
      return handles.get(did) ?? undefined;
    },
    didOfHandle: (handle) => nameService()?.didOfHandle(handle),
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
      } catch {}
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
