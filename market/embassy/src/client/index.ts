import { cell } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { lens } from "@pol/qr";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { EmbassyPlaces, SocialPlatform } from "../model.ts";
import type { EmbassyFace, EmbassySocialReturn, Names } from "./face.ts";
import { squareLogo } from "./lib/image.ts";
import { openLink, publicOrigin, shownHost } from "./lib/site.ts";
import { EmbassyPage } from "./page.tsx";
import { embassyStore } from "./store.ts";

export const inject = ["slots", "model.embassy"];

const PLACES: { readonly [K in keyof EmbassyPlaces]: { readonly kind: "list"; readonly scope: "root" } } = {
  "embassy.today": { kind: "list", scope: "root" },
  "embassy.apps": { kind: "list", scope: "root" },
  "embassy.channels": { kind: "list", scope: "root" },
  "embassy.roles": { kind: "list", scope: "root" },
};

const SOCIAL_RETURN_KEYS = ["connected", "social_err", "platform"] as const;
const SOCIAL_SET: ReadonlySet<string> = new Set(["x", "ins", "fb", "threads", "bsky", "farcaster"]);

function readSocialReturn(search: string): EmbassySocialReturn | null {
  if (!search) return null;
  const q = new URLSearchParams(search);
  const connected = q.get("connected") ?? "";
  if (SOCIAL_SET.has(connected)) return { connected: connected as SocialPlatform };
  const reason = q.get("social_err") ?? "";
  if (!reason) return null;
  const pl = q.get("platform") ?? "";
  return { reason, ...(SOCIAL_SET.has(pl) ? { platform: pl as SocialPlatform } : {}) };
}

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
      remove: model.remove,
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
      ...(model.setProviderCredentials ? { setProviderCredentials: model.setProviderCredentials } : {}),
      ...(model.probeProvider ? { probeProvider: model.probeProvider } : {}),
      ...(model.setRoutes ? { setRoutes: model.setRoutes } : {}),
      ...(model.saveCustomProvider ? { saveCustomProvider: model.saveCustomProvider } : {}),
      ...(model.removeCustomProvider ? { removeCustomProvider: model.removeCustomProvider } : {}),
      refreshSocialAccounts: model.refreshSocialAccounts,
      startSocialAuth: model.startSocialAuth,
      createSocialConnectLink: model.createSocialConnectLink,
      connectSocialAccount: model.connectSocialAccount,
      disconnectSocialAccount: model.disconnectSocialAccount,
      setSocialGrant: model.setSocialGrant,
      saveSocialEntity: model.saveSocialEntity,
      removeSocialEntity: model.removeSocialEntity,
      decline: model.decline,
      object: model.object,
      rename: model.rename,
      rekey: model.rekey,
      visa: model.visa,
      readQuota: model.readQuota,
      readQuotaPerson: model.readQuotaPerson,
      setQuotaLimit: model.setQuotaLimit,
      resetQuota: model.resetQuota,
      grantQuota: model.grantQuota,
      revokeQuota: model.revokeQuota,
      ...(model.revokeGarden ? { revokeGarden: model.revokeGarden } : {}),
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
  const socialReturn = cell<EmbassySocialReturn | null>(readSocialReturn(globalThis.location?.search ?? ""));
  const clearSocialReturn = (): void => {
    socialReturn.set(null);
    if (!globalThis.location || !globalThis.history) return;
    const url = new URL(globalThis.location.href);
    if (!SOCIAL_RETURN_KEYS.some((k) => url.searchParams.has(k))) return;
    for (const k of SOCIAL_RETURN_KEYS) url.searchParams.delete(k);
    globalThis.history.replaceState(globalThis.history.state, "", url.pathname + url.search + url.hash);
  };
  const face: EmbassyFace = {
    hooks: { embassy: model.sources.embassy, names, probing, switching, socialReturn, quota: model.sources.quota },
    ...actions,
    startSocialAuth: (platform) => actions.startSocialAuth(platform, globalThis.location?.pathname || "/embassy"),
    createSocialConnectLink: (platform) => actions.createSocialConnectLink(platform, publicOrigin()),
    clearSocialReturn,
    openExternal: (url) => globalThis.location.assign(url),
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
    ...(actions.probeProvider
      ? {
          async probeProvider(provider: string) {
            probing.set(new Set([...probing.getSnapshot(), provider]));
            try {
              await actions.probeProvider?.(provider);
            } finally {
              probing.set(new Set([...probing.getSnapshot()].filter((k) => k !== provider)));
            }
          },
        }
      : {}),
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
