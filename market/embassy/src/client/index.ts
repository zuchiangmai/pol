import { type Cell, cell, derive, notYet, shortName } from "@pol/app-kit";
import { lens } from "@pol/qr";
import { bindUnwrappedCommands, namesCell, sayError } from "@pol/ui/helpers";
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

async function trackBusy(busy: Cell<ReadonlySet<string>>, id: string, fn: () => Promise<unknown>): Promise<void> {
  busy.set(new Set([...busy.getSnapshot(), id]));
  try {
    await fn();
  } finally {
    busy.set(new Set([...busy.getSnapshot()].filter((k) => k !== id)));
  }
}

export function apply(ctx: Context): void {
  const model = ctx["model.embassy"];
  const cmds = bindUnwrappedCommands(model.commands, "embassy");
  const names = derive([namesCell(ctx), model.sources.embassy], (base, emb): Names => {
    const handles = emb.handles ?? {};
    const byHandle = new Map<string, string>();
    for (const [did, handle] of Object.entries(handles)) {
      const clean = handle.trim().replace(/^@+/, "").toLowerCase();
      if (clean !== "") byHandle.set(clean, did);
    }
    return {
      of: (did) => {
        const got = base.of(did);
        const h = handles[did];
        return h && !base.handle(did) && got === shortName(did) ? `@${h}` : got;
      },
      handle: (did) => (did === "" ? undefined : (base.handle(did) ?? handles[did])),
      didOfHandle: (handle) => base.didOfHandle(handle) ?? byHandle.get(handle.trim().replace(/^@+/, "").toLowerCase()),
    };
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
    invite: () => cmds.invite(),
    codeOf: async (inv) => (await cmds.inviteCode({ id: inv.id })).code,
    revoke: async (inv) => void (await cmds.revokeInvite({ id: inv.id })),
    admit: async (join) => void (await cmds.admit({ who: join.by })),
    appoint: async (who, kind, on) => void (await cmds.appoint({ who, kind, on })),
    vote: async (who, on, why) => void (await cmds.vote({ who, on, ...(why !== undefined ? { why } : {}) })),
    remove: async (who) => void (await cmds.remove({ who })),
    resign: async (kind) => void (await cmds.resign({ kind })),
    edit: async (field, value) => void (await cmds.setSite({ [field]: value })),
    setAdmit: async (mode) => void (await cmds.setSite({ admit: mode })),
    logo: async (src) => void (await cmds.setSite({ logo: src })),
    setOpen: async (on) => void (await cmds.setSite({ open: on })),
    setClosed: async (on) => void (await cmds.setSite({ closed: on })),
    setKey: async (kind, value) => void (await cmds.setKey({ kind, value })),
    setAppKeys: async (platform, values) => void (await cmds.setAppKeys({ platform, values })),
    setProviderCredentials: async (provider, values) => void (await cmds.setProviderCredentials({ provider, values })),
    probeProvider: (provider) => trackBusy(probing, provider, () => cmds.probeProvider({ provider })),
    setRoutes: async (input) => void (await cmds.setRoutes(input)),
    saveCustomProvider: async (input) => void (await cmds.saveCustomProvider(input)),
    removeCustomProvider: async (id) => void (await cmds.removeCustomProvider({ id })),
    refreshSocialAccounts: async () => void (await cmds.refreshSocial()),
    startSocialAuth: (platform) => cmds.startSocialAuth({ platform, returnTo: globalThis.location?.pathname || "/embassy" }),
    createSocialConnectLink: (platform) => cmds.createSocialConnectLink({ platform, origin: publicOrigin() }),
    connectSocialAccount: async (platform, input) => void (await cmds.connectSocial({ platform, ...input })),
    disconnectSocialAccount: async (platform, account) => void (await cmds.disconnectSocial({ platform, account })),
    setSocialGrant: async (input) => void (await cmds.setSocialGrant(input)),
    saveSocialEntity: async (input) => (await cmds.saveSocialEntity(input)).key,
    removeSocialEntity: async (key) => void (await cmds.removeSocialEntity({ key })),
    clearSocialReturn,
    openExternal: (url) => globalThis.location.assign(url),
    decline: () => unsupported("record for declining a join (specs/city.md): a join waits until it is admitted"),
    object: () => unsupported("record for objecting to a proposal"),
    rename: () => unsupported("record for a coordinator to name a resident"),
    rekey: () => unsupported("record for moving a resident to a new identity"),
    visa: () => unsupported("visa code: residency is on the city's chain, read by anyone who holds it"),
    aiBudgets: (input) => cmds.aiBudgets(input),
    previewAiBudget: (input) => cmds.previewAiBudget(input),
    setAiBudget: (input) => cmds.setAiBudget(input),
    readQuota: async () => void (await cmds.quota({ refresh: true })),
    readQuotaPerson: async (did) => void (await cmds.quotaPerson({ who: did })),
    setQuotaLimit: async (meter, perPerson, perCity) =>
      void (await cmds.setQuota({
        meter,
        ...(perPerson !== undefined ? { perPerson } : {}),
        ...(perCity !== undefined ? { perCity } : {}),
      })),
    resetQuota: async (did) => void (await cmds.resetQuota({ who: did })),
    grantQuota: async (input) =>
      void (await cmds.grantQuota({ who: input.to, meter: input.meter, amount: input.amount, until: input.until })),
    revokeQuota: async (grant) =>
      void (await cmds.revokeQuota({ id: grant.id, type: grant.type, key: grant.key, to: grant.to, by: grant.by })),
    revokeGarden: async (did, reason) => void (await cmds.revokeGarden({ who: did, ...(reason !== undefined ? { reason } : {}) })),
    setService: (id, on) => trackBusy(switching, id, () => cmds.setService({ id, on })),
    probeKey: (kind) => trackBusy(probing, kind, () => cmds.probeKey({ kind })),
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
