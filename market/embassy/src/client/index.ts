import { cell, notYet, unwrapOutcome } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { lens } from "@pol/qr";
import { bindCommands, sayError } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { EmbassyPlaces, SocialPlatform } from "../model.ts";
import { squareLogo } from "./lib/image.ts";
import { EmbassyPage } from "./page.tsx";
import { embassyStore } from "./store.ts";
import type { EmbassyFace, EmbassySocialReturn, Names } from "./types.ts";

export const inject = ["slots", "model.embassy"];

const PLACES: { readonly [K in keyof EmbassyPlaces]: { readonly kind: "list"; readonly scope: "root" } } = {
  "embassy.today": { kind: "list", scope: "root" },
  "embassy.apps": { kind: "list", scope: "root" },
  "embassy.channels": { kind: "list", scope: "root" },
  "embassy.roles": { kind: "list", scope: "root" },
};

const SOCIAL_RETURN_KEYS = ["connected", "social_err", "platform"] as const;
const SOCIAL_SET: ReadonlySet<string> = new Set(["x", "ins", "fb", "threads", "bsky", "farcaster"]);
const SITE_KEY = "sibian:site";
const ORIGIN_RE = /^https?:\/\/[^/?#\s]+$/;
const APP_LINK =
  /^\/(events|live|archive|passport|kiln|workshop|agora|garden|friends|embassy|curate|poap|echo|plaza|spaces|bulletin|sola|clock|tape|health|settings)(\/[^\s]*)?$/;

interface SiteInfo {
  readonly at: string;
  readonly canonical: string;
  readonly aliases: readonly string[];
}

const hereOrigin = (): string => (typeof location === "undefined" ? "" : location.origin);

function knownSite(): SiteInfo | null {
  try {
    const v = JSON.parse(localStorage.getItem(SITE_KEY) ?? "null") as Partial<SiteInfo> | null;
    if (v && v.at === hereOrigin() && typeof v.canonical === "string" && ORIGIN_RE.test(v.canonical) && Array.isArray(v.aliases)) {
      return v as SiteInfo;
    }
  } catch {}
  return null;
}

const publicOrigin = (): string => knownSite()?.canonical ?? hereOrigin();

function shownHost(): string {
  try {
    return new URL(publicOrigin()).host;
  } catch {
    return "";
  }
}

function isOwnOrigin(url: string): boolean {
  let o: string;
  try {
    o = new URL(url).origin;
  } catch {
    return false;
  }
  if (o === hereOrigin()) return true;
  const k = knownSite();
  return !!k && (o === k.canonical || k.aliases.includes(o));
}

function openLink(code: string): string | boolean {
  let u: URL;
  try {
    u = new URL(code.trim());
  } catch {
    return false;
  }
  const path = u.pathname.replace(/\/+$/, "");
  const joinCity = /^\/(?:passport\/)?join\/([^/?#\s]+)$/.exec(path);
  const joinHere = /^\/(?:passport\/)?join$/.test(path) && u.hash.length > 1;
  const atInvite = /^\/@[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/i.test(path) && u.hash.length > 1;
  if (!/^https?:$/.test(u.protocol) || !(joinCity || joinHere || atInvite || APP_LINK.test(path))) return false;
  if (isOwnOrigin(u.href)) {
    if (joinCity) return `/passport/join/${joinCity[1]}${u.hash}`;
    if (joinHere) return `/join${u.hash}`;
    if (atInvite) return `${path}${u.hash}`;
    return `${path}${u.search}`;
  }
  window.open(u.href, "_blank", "noopener");
  return true;
}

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

async function unsupported(what: string): Promise<never> {
  throw sayError("embassy", notYet(`pol has no ${what} yet`));
}

export function apply(ctx: Context): void {
  const model = ctx["model.embassy"];
  const cmds = bindCommands(model.commands, "embassy");
  const nameService = (): NameService | undefined => ctx.get("names", false) as NameService | undefined;

  const namesNow = (): Names => {
    const handles = model.sources.embassy.getSnapshot().handles ?? {};
    const byHandle = new Map<string, string>();
    for (const [did, handle] of Object.entries(handles)) {
      const clean = handle.trim().replace(/^@+/, "").toLowerCase();
      if (clean !== "") byHandle.set(clean, did);
    }
    return {
      of: (did) => nameService()?.of(did) ?? shortName(did),
      handle(did) {
        if (did === "") return undefined;
        return nameService()?.handle(did) ?? handles[did];
      },
      didOfHandle(handle) {
        const clean = handle.trim().replace(/^@+/, "").toLowerCase();
        return nameService()?.didOfHandle(handle) ?? byHandle.get(clean);
      },
    };
  };
  const names = cell<Names>(namesNow());
  let lastHandles = model.sources.embassy.getSnapshot().handles;
  const stopEmbassy = model.sources.embassy.subscribe(() => {
    const nextHandles = model.sources.embassy.getSnapshot().handles;
    if (nextHandles !== lastHandles) {
      lastHandles = nextHandles;
      names.set(namesNow());
    }
  });
  ctx.effect(() => stopEmbassy, "embassy.handles");
  ctx.on("names/changed", () => names.set(namesNow()));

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
    invite: () => unwrapOutcome(cmds.invite()),
    codeOf: async (inv) => (await unwrapOutcome(cmds.inviteCode({ id: inv.id }))).code,
    revoke: async (inv) => {
      await unwrapOutcome(cmds.revokeInvite({ id: inv.id }));
    },
    admit: async (join) => {
      await unwrapOutcome(cmds.admit({ who: join.by }));
    },
    appoint: async (who, kind, on) => {
      await unwrapOutcome(cmds.appoint({ who, kind, on }));
    },
    vote: async (who, on, why) => {
      await unwrapOutcome(cmds.vote({ who, on, ...(why !== undefined ? { why } : {}) }));
    },
    remove: async (who) => {
      await unwrapOutcome(cmds.remove({ who }));
    },
    resign: async (kind) => {
      await unwrapOutcome(cmds.resign({ kind }));
    },
    edit: async (field, value) => {
      await unwrapOutcome(cmds.setSite({ [field]: value }));
    },
    setAdmit: async (mode) => {
      await unwrapOutcome(cmds.setSite({ admit: mode }));
    },
    logo: async (src) => {
      await unwrapOutcome(cmds.setSite({ logo: src }));
    },
    setOpen: async (on) => {
      await unwrapOutcome(cmds.setSite({ open: on }));
    },
    setClosed: async (on) => {
      await unwrapOutcome(cmds.setSite({ closed: on }));
    },
    setKey: async (kind, value) => {
      await unwrapOutcome(cmds.setKey({ kind, value }));
    },
    setAppKeys: async (platform, values) => {
      await unwrapOutcome(cmds.setAppKeys({ platform, values }));
    },
    setProviderCredentials: async (provider, values) => {
      await unwrapOutcome(cmds.setProviderCredentials({ provider, values }));
    },
    probeProvider: async (provider) => {
      probing.set(new Set([...probing.getSnapshot(), provider]));
      try {
        await unwrapOutcome(cmds.probeProvider({ provider }));
      } finally {
        probing.set(new Set([...probing.getSnapshot()].filter((k) => k !== provider)));
      }
    },
    setRoutes: async (input) => {
      await unwrapOutcome(cmds.setRoutes(input));
    },
    saveCustomProvider: async (input) => {
      await unwrapOutcome(cmds.saveCustomProvider(input));
    },
    removeCustomProvider: async (id) => {
      await unwrapOutcome(cmds.removeCustomProvider({ id }));
    },
    refreshSocialAccounts: async () => {
      await unwrapOutcome(cmds.refreshSocial());
    },
    startSocialAuth: (platform) => unwrapOutcome(cmds.startSocialAuth({ platform, returnTo: globalThis.location?.pathname || "/embassy" })),
    createSocialConnectLink: (platform) => unwrapOutcome(cmds.createSocialConnectLink({ platform, origin: publicOrigin() })),
    connectSocialAccount: async (platform, input) => {
      await unwrapOutcome(cmds.connectSocial({ platform, ...input }));
    },
    disconnectSocialAccount: async (platform, account) => {
      await unwrapOutcome(cmds.disconnectSocial({ platform, account }));
    },
    setSocialGrant: async (input) => {
      await unwrapOutcome(cmds.setSocialGrant(input));
    },
    saveSocialEntity: async (input) => (await unwrapOutcome(cmds.saveSocialEntity(input))).key,
    removeSocialEntity: async (key) => {
      await unwrapOutcome(cmds.removeSocialEntity({ key }));
    },
    clearSocialReturn,
    openExternal: (url) => globalThis.location.assign(url),
    decline: () => unsupported("record for declining a join (specs/city.md): a join waits until it is admitted"),
    object: () => unsupported("record for objecting to a proposal"),
    rename: () => unsupported("record for a coordinator to name a resident"),
    rekey: () => unsupported("record for moving a resident to a new identity"),
    visa: () => unsupported("visa code: residency is on the city's chain, read by anyone who holds it"),
    readQuota: async () => {
      await unwrapOutcome(cmds.quota({ refresh: true }));
    },
    readQuotaPerson: async (did) => {
      await unwrapOutcome(cmds.quotaPerson({ who: did }));
    },
    setQuotaLimit: async (meter, perPerson, perCity) => {
      await unwrapOutcome(
        cmds.setQuota({
          meter,
          ...(perPerson !== undefined ? { perPerson } : {}),
          ...(perCity !== undefined ? { perCity } : {}),
        }),
      );
    },
    resetQuota: async (did) => {
      await unwrapOutcome(cmds.resetQuota({ who: did }));
    },
    grantQuota: async (input) => {
      await unwrapOutcome(cmds.grantQuota({ who: input.to, meter: input.meter, amount: input.amount, until: input.until }));
    },
    revokeQuota: async (grant) => {
      await unwrapOutcome(cmds.revokeQuota({ id: grant.id, type: grant.type, key: grant.key, to: grant.to, by: grant.by }));
    },
    revokeGarden: async (did, reason) => {
      await unwrapOutcome(cmds.revokeGarden({ who: did, ...(reason !== undefined ? { reason } : {}) }));
    },
    async setService(id, on) {
      switching.set(new Set([...switching.getSnapshot(), id]));
      try {
        await unwrapOutcome(cmds.setService({ id, on }));
      } finally {
        switching.set(new Set([...switching.getSnapshot()].filter((k) => k !== id)));
      }
    },
    async probeKey(kind) {
      probing.set(new Set([...probing.getSnapshot(), kind]));
      try {
        await unwrapOutcome(cmds.probeKey({ kind }));
      } finally {
        probing.set(new Set([...probing.getSnapshot()].filter((k) => k !== kind)));
      }
    },
    shrink: (file: File): Promise<string> => squareLogo(file),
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
