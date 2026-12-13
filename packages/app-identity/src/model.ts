import {
  type CardAvatar,
  Cards,
  type ClockLike,
  cardAvatarSchema,
  clockNow,
  isReadingBody,
  isStandIn,
  Names,
  readV02,
  SEAT_CLAIM_TYPE,
  SITE_NAME,
  standIn,
} from "@pol/app-kit";
import { type Cell, cell, type Source } from "@pol/app-kit/source";
import { field, fields } from "@pol/boot/config";
import type { AppStore } from "@pol/contract/app";
import { identityOf, type KeyringKv } from "@pol/contract/identity";
import type { CityService, FileService, KeyService, LinkService, RecordClient } from "@pol/device";
import type {} from "@pol/garden/device";
import { domain } from "@pol/locale/words";
import type {} from "@pol/pod";
import {
  type AuditEntry,
  authorize,
  createGenesis,
  DidResolver,
  deriveInitialVault,
  encodeVaultKeyring,
  isValueMap,
  keyBelongs,
  keyMessage,
  newLoginCode,
  type PlcOperation,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  readKeyMessage,
  readLoginCode,
  resolveHandle,
  rotationKey,
  sealKey,
  secretKeySigner,
  submitOperation,
  toMultikey,
  unsealKey,
  type ValueMap,
  waitForSealed,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { type IdentityCommands, identityCommands } from "./commands.ts";
import { type Held, type Keys, keysHere } from "./keys.ts";
import {
  accountOf,
  type ClaimHandleResult,
  checkNumber,
  claimPlcHandle,
  epkOf,
  normalizeLoginCode,
  postSealedWithRetry,
  readRecoveryKey,
  recoverWithKey,
  recoveryText,
  removeRefusal,
  spacedDigits,
} from "./recovery.ts";

declare module "cordis" {
  interface Context {
    identity: IdentityService;
    "model.identity": IdentityModel;
  }
  interface Events {
    "identity/login-code"(info: { readonly url: string; readonly roomUrl: string; readonly until: number }): void;
  }
}

const tId = domain("pol-identity");

export const NAME_TYPE = "garden/name";
export const CARD_TYPE = "site/card";
const CARD_KEY = "card";
const MAX_NICKNAME = 40;
const CODE_MS = 5 * 60_000;

export interface HeadlessIdentityConfig {
  readonly directory: string;
  readonly dev: boolean;
  readonly host: string;
  readonly city: string;
  readonly passive: boolean;
  readonly local: boolean;
  readonly registerUpgrade: boolean;
}

export interface IdentityAccount {
  readonly did: string;
  readonly active: boolean;
  readonly name: string | null;
  readonly handle: string | null;
  readonly homeCity: string | null;
  readonly hasRecoveryKey: boolean;
  readonly recoverySaved: boolean;
  readonly used: number | null;
}

export interface WhoamiView {
  readonly did: string;
  readonly unlocked: boolean;
  readonly name: string | null;
  readonly handle: string | null;
  readonly nickname: string | null;
  readonly avatar: CardAvatar | null;
  readonly homeCity: string | null;
  readonly city: string | null;
  readonly recovery: "unsaved" | "kept" | "none";
}

export interface IdentitySnapshot {
  readonly active: WhoamiView | null;
  readonly accounts: readonly IdentityAccount[];
  readonly ready: boolean;
}

export interface CreateIdentityInput {
  readonly name?: string | undefined;
  readonly nickname?: string | undefined;
  readonly city?: string | undefined;
  readonly directory?: string | undefined;
  readonly host?: string | undefined;
  readonly dev?: boolean | undefined;
  readonly submitPlc?: boolean | undefined;
  readonly saveRecovery?: boolean | undefined;
  readonly fetch?: typeof fetch | undefined;
}

export interface CreateIdentityResult {
  readonly did: string;
  readonly name: string | null;
  readonly nickname: string | null;
  readonly recoveryKey: string;
  readonly op: PlcOperation;
}

export interface ReceiveLoginComparison {
  readonly did: string;
  readonly checkNumber: string;
  readonly replaces: boolean;
}

export interface ReceiveLoginOptions {
  readonly host?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly intervalMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly onCode?: ((info: { readonly url: string; readonly roomUrl: string; readonly until: number }) => void) | undefined;
  readonly confirm?: ((comparison: ReceiveLoginComparison) => boolean | Promise<boolean>) | undefined;
}

export interface GiveLoginPreview {
  readonly did: string;
  readonly site: string;
  readonly city: string | undefined;
  readonly name: string | undefined;
  readonly checkNumber: string;
}

export interface GiveLoginOptions {
  readonly did?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly confirm?: ((preview: GiveLoginPreview) => boolean | Promise<boolean>) | undefined;
}

export interface GiveLoginResult {
  readonly did: string;
  readonly site: string;
  readonly city: string | undefined;
  readonly checkNumber: string;
}

export interface ClaimHandleInput {
  readonly handle?: string | undefined;
  readonly city?: string | undefined;
  readonly directory?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
}

export interface SetProfileInput {
  readonly nickname?: string | undefined;
  readonly handle?: string | undefined;
  readonly avatar?: { readonly bytes: Uint8Array; readonly mime: string } | null | undefined;
  readonly city?: string | undefined;
}

export interface IdentityLoginActions {
  receive(options?: ReceiveLoginOptions): Promise<WhoamiView>;
  previewGive(
    code: string,
    options?: { readonly did?: string | undefined; readonly fetch?: typeof fetch | undefined },
  ): Promise<GiveLoginPreview>;
  give(code: string, options?: GiveLoginOptions): Promise<GiveLoginResult>;
  recover(
    account: string,
    recoveryKey: string,
    options?: { readonly directory?: string | undefined; readonly dev?: boolean | undefined; readonly fetch?: typeof fetch | undefined },
  ): Promise<WhoamiView>;
}

export interface IdentityModel {
  readonly sources: { readonly identity: Source<IdentitySnapshot> };
  readonly commands: IdentityCommands;
  keysStore(): Keys;
  keyringKv(): KeyringKv | undefined;
  markRecoverySaved(did?: string): Promise<void>;
}

function cleanNickname(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_NICKNAME);
}

function cleanBaseMap(raw: unknown): ValueMap {
  if (!isValueMap(raw)) return {};
  const { v02: _v02, ...rest } = raw;
  return rest;
}

function extractCardProfile(raw: ValueMap | undefined): { readonly nickname: string | null; readonly avatar: CardAvatar | null } {
  if (!raw) return { nickname: null, avatar: null };
  const name = typeof raw.name === "string" && raw.name.trim() !== "" ? raw.name.trim() : null;
  const avatar = cardAvatarSchema.is(raw.avatar) ? raw.avatar : null;
  return { nickname: name, avatar };
}

function hasRemainingCardFields(body: ValueMap): boolean {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name !== "") return true;
  if (body.avatar !== undefined) return true;
  const bio = typeof body.bio === "string" ? body.bio.trim() : "";
  if (bio !== "") return true;
  if (Array.isArray(body.links) && body.links.length > 0) return true;
  if (typeof body.direction === "string" && body.direction.trim() !== "") return true;
  if (Array.isArray(body.blocks) && body.blocks.length > 0) return true;
  return false;
}

function buildCardBody(base: ValueMap, updates: { readonly name?: string; readonly avatar?: CardAvatar | null }): ValueMap {
  const prevName = typeof base.name === "string" ? base.name : "";
  const nextName = updates.name !== undefined ? updates.name : prevName;
  const bio = typeof base.bio === "string" ? base.bio : "";
  const links = Array.isArray(base.links) ? base.links : [];
  const nextAvatar =
    updates.avatar !== undefined ? (updates.avatar ?? undefined) : cardAvatarSchema.is(base.avatar) ? base.avatar : undefined;
  const { name: _n, bio: _b, links: _l, avatar: _a, v02: _v, ...extra } = base;
  return {
    ...extra,
    name: nextName,
    bio,
    links,
    ...(nextAvatar !== undefined ? { avatar: nextAvatar } : {}),
  };
}

function localReadStore(store: RecordClient): AppStore {
  const query = typeof store.localQuery === "function" ? store.localQuery.bind(store) : store.query.bind(store);
  return {
    query,
    write: store.write.bind(store),
    remove: store.remove.bind(store),
    verify: store.verify.bind(store),
  };
}

async function loadStoredCard(
  store: RecordClient,
  city: string,
  did: string,
): Promise<{ readonly hasOwn: boolean; readonly base: ValueMap }> {
  const local = localReadStore(store);
  const held = await local.query({ by: did, to: city, type: CARD_TYPE, key: CARD_KEY });
  const own = held
    .filter((r) => r.header.by === did && r.header.key === CARD_KEY && !(r.header.by === city && isReadingBody(r.body)))
    .sort((a, b) => Number(b.header.at) - Number(a.header.at))[0];
  if (own) return { hasOwn: true, base: cleanBaseMap(own.body) };
  const v02 = await readV02(local, city, [CARD_TYPE]);
  const linkedOld = isStandIn(did) ? undefined : v02.links.old(did);
  const oldId = isStandIn(did) ? did : linkedOld === undefined ? undefined : standIn(linkedOld);
  const archived = oldId === undefined ? undefined : v02.of(Cards).find((c) => c.by === oldId);
  return { hasOwn: false, base: archived ? cleanBaseMap(archived.body) : {} };
}

export class IdentityService extends Service implements IdentityModel {
  static readonly Config = fields<HeadlessIdentityConfig>({
    directory: field.string(""),
    dev: field.boolean(false),
    host: field.string(""),
    city: field.string(""),
    passive: field.boolean(false),
    local: field.boolean(false),
    registerUpgrade: field.boolean(false),
  });
  static readonly about = {
    title: "Identity",
    summary: "Headless device identity keyring, DID creation, handover login, recovery, and profile claims",
    version: "0.0.0",
  };

  readonly sources: { readonly identity: Source<IdentitySnapshot> };
  readonly commands: IdentityCommands;
  private readonly home: Context;
  private readonly m: {
    readonly config: HeadlessIdentityConfig;
    readonly snapshot: Cell<IdentitySnapshot>;
    keys: Keys | undefined;
    keyring: KeyringKv | undefined;
    keyringOpened: boolean;
    signedOut: boolean;
    resolvers: Map<string, DidResolver>;
    disposed: boolean;
  };

  constructor(ctx: Context, config: HeadlessIdentityConfig) {
    super(ctx, "identity");
    this.home = ctx;
    const snapshot = cell<IdentitySnapshot>({ active: null, accounts: [], ready: false });
    this.sources = {
      identity: { getSnapshot: snapshot.getSnapshot, subscribe: snapshot.subscribe },
    };
    this.m = {
      config,
      snapshot,
      keys: undefined,
      keyring: undefined,
      keyringOpened: false,
      signedOut: false,
      resolvers: new Map(),
      disposed: false,
    };

    this.commands = identityCommands({
      whoami: () => this.whoami(),
      accounts: () => this.accounts(),
      create: (input) => this.create(input),
      unlock: (did) => this.unlock(did),
      signOut: () => this.signOut(),
      removeAccount: (did, options) => this.removeAccount(did, options),
      login: {
        receive: (options) => this.receiveLogin(options),
        previewGive: (code, options) => this.previewGiveLogin(code, options),
        give: (code, options) => this.giveLogin(code, options),
        recover: (account, recoveryKey, options) => this.recoverLogin(account, recoveryKey, options),
      },
      claimHandle: (input) => this.claimHandle(input),
      setProfile: (input) => this.setProfile(input),
    });

    ctx.effect(
      () => () => {
        this.m.disposed = true;
      },
      "app-identity.dispose",
    );

    if (!config.passive) {
      ctx.on("registration/recovery-key", async (did) => {
        const store = this.keysStore();
        const held = await store.get(did);
        return held?.did === did ? held.rotation : undefined;
      });
      ctx.on("pod/anchor", (anchor) => {
        const activeDid = this.home.get("keys")?.did();
        if (activeDid) void this.keysStore().note(activeDid, { homeCity: anchor });
      });
      ctx.on("keys/vault", (did, vault) => {
        void this.keysStore().note(did, { vault });
      });
      ctx.on("keys/recovery-cleared", (did) => {
        void this.keysStore().note(did, { recoveryAge: null });
      });
      ctx.on("keys/loaded", () => {
        this.m.signedOut = false;
        void this.refreshSnapshot().catch(() => undefined);
      });
      ctx.on("keys/unloaded", () => {
        this.m.signedOut = true;
        void this.refreshSnapshot().catch(() => undefined);
      });
      ctx.on("names/changed", () => {
        void this.refreshSnapshot().catch(() => undefined);
      });
    }
  }

  async [Service.init](): Promise<void> {
    if (this.m.config.passive) {
      this.m.snapshot.set({ active: null, accounts: [], ready: true });
      return;
    }
    const keys = this.keysStore();
    let unlocked: Held | undefined;
    try {
      unlocked = await keys.load();
    } catch {
      unlocked = undefined;
    }
    if (this.m.disposed) return;
    if (unlocked) {
      const hydrated = await this.ensureVault(unlocked);
      if (this.m.disposed) return;
      await this.activate(hydrated);
      if (hydrated.vault !== undefined) {
        void this.home
          .get("pod")
          ?.syncKeychain()
          .catch(() => undefined);
      }
    }
    await this.refreshSnapshot().catch(() => {
      if (!this.m.disposed) this.m.snapshot.set({ active: null, accounts: [], ready: true });
    });
  }

  async syncFromDisk(): Promise<void> {
    if (this.m.disposed || this.m.config.passive) return;
    const keys = this.keysStore();
    let held: Held | undefined;
    try {
      held = await keys.load();
    } catch {
      held = undefined;
    }
    if (this.m.disposed) return;
    const loadedDid = this.home.get("keys")?.did();
    if (held) {
      if (held.did !== loadedDid) {
        this.m.signedOut = false;
        const hydrated = await this.ensureVault(held);
        if (this.m.disposed) return;
        await this.activate(hydrated);
        if (hydrated.vault !== undefined) {
          void this.home
            .get("pod")
            ?.syncKeychain()
            .catch(() => undefined);
        }
        await this.refreshSnapshot().catch(() => undefined);
      }
    } else if (loadedDid !== undefined || (this.home.get("podSession", false) && !this.home.get("activePod", false))) {
      await this.activate();
      await this.refreshSnapshot().catch(() => undefined);
    }
  }

  private nowMs(): number {
    return clockNow(this.home.get("clock") as ClockLike | undefined);
  }

  keysStore(): Keys {
    if (!this.m.keys) {
      if (!this.m.keyringOpened) {
        this.m.keyringOpened = true;
        this.m.keyring = this.home.bail("identity/keyring");
      }
      const clock: ClockLike = { now: () => this.nowMs() };
      this.m.keys = this.m.keyring ? keysHere(this.m.keyring, clock) : keysHere(undefined, clock);
    }
    return this.m.keys;
  }

  keyringKv(): KeyringKv | undefined {
    this.keysStore();
    return this.m.keyring;
  }

  private resolveDirectory(override?: string): string {
    if (override && override.trim() !== "") return override.replace(/\/$/, "");
    if (this.m.config.directory !== "") return this.m.config.directory.replace(/\/$/, "");
    const store = this.home.get("store") as RecordClient | undefined;
    if (store?.directory) return store.directory.replace(/\/$/, "");
    return "https://plc.zuzalu.ink";
  }

  private resolveDev(override?: boolean): boolean {
    if (override !== undefined) return override;
    if (this.m.config.dev) return true;
    const directory = this.resolveDirectory();
    return /^http:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/.test(directory);
  }

  private resolveHost(override?: string): string {
    if (override && override.trim() !== "") return override.replace(/\/$/, "");
    if (this.m.config.host !== "") return this.m.config.host.replace(/\/$/, "");
    const link = this.home.get("link") as LinkService | undefined;
    if (link?.origin) return link.origin.replace(/\/$/, "");
    if (typeof location !== "undefined" && location.origin && location.origin !== "null") return location.origin.replace(/\/$/, "");
    return "http://127.0.0.1:4100";
  }

  private resolveCity(override?: string): string {
    if (override !== undefined && override.trim() !== "") return override.trim();
    if (this.m.config.city !== "") return this.m.config.city;
    const citySvc = this.home.get("city") as CityService | undefined;
    return citySvc?.now().did ?? "";
  }

  private resolverFor(directory: string, dev: boolean, customFetch?: typeof fetch): DidResolver {
    const cleanDirectory = directory.replace(/\/$/, "");
    if (customFetch) {
      return new DidResolver({ directory: cleanDirectory, dev, refreshMs: 0, fetch: customFetch });
    }
    const store = this.home.get("store") as RecordClient | undefined;
    if (store && typeof store.resolverFor === "function") {
      return store.resolverFor(cleanDirectory, dev);
    }
    if (store?.resolver && store.directory.replace(/\/$/, "") === cleanDirectory) {
      return store.resolver;
    }
    const cacheKey = `${cleanDirectory}|${dev ? "1" : "0"}`;
    let cached = this.m.resolvers.get(cacheKey);
    if (!cached) {
      cached = new DidResolver({ directory: cleanDirectory, dev, refreshMs: 0 });
      this.m.resolvers.set(cacheKey, cached);
    }
    return cached;
  }

  private async ensureVault(held: Held): Promise<Held> {
    if (held.vault !== undefined || held.rotation === undefined) return held;
    const vault = await deriveInitialVault(held.did, held.rotation.secret);
    await this.keysStore().note(held.did, { vault });
    return { ...held, vault };
  }

  private async activate(held?: Held): Promise<void> {
    const keys = this.home.get("keys");
    if (!keys) return;
    const change = () => {
      if (held) keys.load(identityOf(held.did, held.secret, held.vault, held.recoveryAge));
      else keys.unload();
    };
    const session = this.home.get("podSession", false);
    if (session) await session.activate(held?.did, change, held?.homeCity);
    else change();
  }

  private async commitActive(held: Held): Promise<Held> {
    this.m.signedOut = false;
    const city = this.resolveCity();
    const withHome = held.homeCity === undefined && city !== "" ? { ...held, homeCity: city } : held;
    await this.keysStore().save(withHome, true);
    const hydrated = await this.ensureVault(withHome);
    await this.activate(hydrated);
    if (hydrated.vault !== undefined) {
      void this.home
        .get("pod")
        ?.syncKeychain()
        .catch(() => undefined);
    }
    await this.refreshSnapshot();
    return hydrated;
  }

  private async resolveGardenHandle(
    did: string,
    held: Held | undefined,
    city: string,
  ): Promise<{ readonly name: string | null; readonly handle: string | null }> {
    const store = this.home.get("store") as RecordClient | undefined;
    if (store && city !== "") {
      const localNames = await Names.list(localReadStore(store), { by: did, to: city }).catch(() => []);
      const latestLocal = localNames.find((item) => item.by === did && item.key.trim() !== "");
      if (latestLocal) {
        const cityCached = held?.profiles?.[city];
        return { name: latestLocal.key.trim().toLowerCase(), handle: cityCached?.handle ?? held?.handle ?? null };
      }
    }
    const cityCached = city !== "" ? held?.profiles?.[city] : undefined;
    return {
      name: cityCached?.name ?? held?.name ?? null,
      handle: cityCached?.handle ?? held?.handle ?? null,
    };
  }

  private async buildWhoami(did: string, held: Held | undefined): Promise<WhoamiView> {
    const city = this.resolveCity();
    const unlockedDid = this.home.get("keys")?.did();
    const { name, handle } = await this.resolveGardenHandle(did, held, city);
    const store = this.home.get("store") as RecordClient | undefined;
    const card =
      store && city !== ""
        ? await loadStoredCard(store, city, did)
            .then(({ base }) => extractCardProfile(Object.keys(base).length > 0 ? base : undefined))
            .catch(() => ({ nickname: null, avatar: null }))
        : { nickname: null, avatar: null };
    const recovery: WhoamiView["recovery"] = held?.rotation ? (held.saved !== undefined ? "kept" : "unsaved") : "none";
    return {
      did,
      unlocked: unlockedDid === did,
      name,
      handle,
      nickname: card.nickname,
      avatar: card.avatar,
      homeCity: held?.homeCity ?? null,
      city: city !== "" ? city : null,
      recovery,
    };
  }

  private buildAccounts(allHeld: readonly Held[], activeDid: string | undefined): readonly IdentityAccount[] {
    const city = this.resolveCity();
    return allHeld.map((item) => {
      const cityProfile = city !== "" ? item.profiles?.[city] : undefined;
      return {
        did: item.did,
        active: item.did === activeDid,
        name: cityProfile?.name ?? item.name ?? null,
        handle: cityProfile?.handle ?? item.handle ?? null,
        homeCity: item.homeCity ?? null,
        hasRecoveryKey: Boolean(item.rotation),
        recoverySaved: item.saved !== undefined,
        used: item.used ?? null,
      };
    });
  }

  private async refreshSnapshot(): Promise<IdentitySnapshot> {
    const keys = this.keysStore();
    const [activeHeld, allHeld] = await Promise.all([keys.load(), keys.list()]);
    const unlockedDid = this.m.signedOut ? undefined : this.home.get("keys")?.did();
    const effectiveDid = activeHeld?.did ?? (allHeld.length === 0 ? unlockedDid : undefined);
    const effectiveHeld = activeHeld ?? (effectiveDid !== undefined ? allHeld.find((item) => item.did === effectiveDid) : undefined);
    const active = effectiveDid !== undefined ? await this.buildWhoami(effectiveDid, effectiveHeld) : null;
    const accounts = this.buildAccounts(allHeld, activeHeld?.did);
    const next: IdentitySnapshot = { active, accounts, ready: true };
    if (!this.m.disposed) this.m.snapshot.set(next);
    return next;
  }

  private async whoami(): Promise<WhoamiView | null> {
    const snap = await this.refreshSnapshot();
    return snap.active;
  }

  private async accounts(): Promise<readonly IdentityAccount[]> {
    const keys = this.keysStore();
    const [activeHeld, allHeld] = await Promise.all([keys.load(), keys.list()]);
    return this.buildAccounts(allHeld, activeHeld?.did);
  }

  private async create(input: CreateIdentityInput = {}): Promise<CreateIdentityResult> {
    const cleanName = input.name !== undefined && input.name.trim() !== "" ? input.name.trim().toLowerCase() : undefined;
    if (cleanName !== undefined && !SITE_NAME.test(cleanName)) {
      throw Object.assign(new Error(tId("2 to 32 characters: lowercase letters, numbers and hyphens")), { word: "bad" });
    }
    const nick = cleanNickname(input.nickname);
    const directory = this.resolveDirectory(input.directory);
    const dev = this.resolveDev(input.dev);
    const host = this.resolveHost(input.host);
    const city = this.resolveCity(input.city);
    const fetchFn = input.fetch ?? fetch;

    const secret = randomSecretKey();
    const rotationSecret = randomRotationSecret("p256");
    const devHandle = cleanName ? `${cleanName}.localhost` : undefined;
    const { did, op } = await createGenesis({
      rotation: rotationKey("p256", rotationSecret),
      zuKeys: [toMultikey(publicKeyOf(secret))],
      handles: dev && devHandle ? [devHandle] : [],
    });

    if (input.submitPlc !== false) {
      await submitOperation(directory, did, op, fetchFn);
      if (dev && devHandle && host !== "") {
        const url = `${host}/.well-known/dev-handle`;
        await fetchFn(url, {
          method: "POST",
          body: devHandle,
          headers: { authorization: await authorize(did, url, secretKeySigner(secret)) },
        }).catch(() => undefined);
      }
    }

    const vault = await deriveInitialVault(did, rotationSecret);
    const now = this.nowMs();
    const held: Held = {
      did,
      secret,
      vault,
      rotation: { curve: "p256", secret: rotationSecret },
      ...(input.saveRecovery ? { saved: now } : {}),
      ...(cleanName ? { name: cleanName } : {}),
      ...(city !== ""
        ? {
            homeCity: city,
            ...(cleanName ? { profiles: { [city]: { name: cleanName } } } : {}),
          }
        : {}),
    };

    await this.commitActive(held);

    const store = this.home.get("store") as RecordClient | undefined;
    if (store && city !== "") {
      if (cleanName) {
        const passport = this.home.get("passport") as
          | { heldInvite?(cityDid?: string): { readonly reserved?: { name: string; key: string; code: Uint8Array } } | undefined }
          | undefined;
        const reserved = passport?.heldInvite?.(city)?.reserved;
        if (reserved && reserved.name === cleanName) {
          await store
            .write({ type: SEAT_CLAIM_TYPE, key: reserved.key, to: city, body: { code: reserved.code }, confirmed: true })
            .catch(() => undefined);
        }
        await store.write({ type: NAME_TYPE, key: cleanName, to: city, body: {}, confirmed: true });
        this.home.get("garden")?.forget(did);
      }
      if (nick !== "") {
        await store.write({
          type: CARD_TYPE,
          key: CARD_KEY,
          to: city,
          body: { name: nick, bio: "", links: [] },
          confirmed: true,
        });
      }
      if (cleanName || nick !== "") {
        this.home.emit("names/changed", did);
        await this.refreshSnapshot();
      }
    }

    return {
      did,
      name: cleanName ?? null,
      nickname: nick !== "" ? nick : null,
      recoveryKey: recoveryText({ curve: "p256", secret: rotationSecret }),
      op,
    };
  }

  private async unlock(did?: string): Promise<WhoamiView | null> {
    const keys = this.keysStore();
    if (did !== undefined && !(await keys.activate(did))) return null;
    const held = await keys.load();
    if (!held) {
      await this.refreshSnapshot();
      return null;
    }
    this.m.signedOut = false;
    const hydrated = await this.ensureVault(held);
    await this.activate(hydrated);
    if (hydrated.vault !== undefined) {
      void this.home
        .get("pod")
        ?.syncKeychain()
        .catch(() => undefined);
    }
    const snap = await this.refreshSnapshot();
    return snap.active;
  }

  private async signOut(): Promise<void> {
    this.m.signedOut = true;
    await this.keysStore().deactivate();
    await this.activate();
    await this.refreshSnapshot();
  }

  private async removeAccount(did?: string, options?: { readonly force?: boolean | undefined }): Promise<void> {
    const keys = this.keysStore();
    const currentDid = (await keys.load())?.did;
    const loadedDid = this.home.get("keys")?.did();
    const target = did ?? currentDid ?? loadedDid;
    if (!target) return;
    const held = await keys.get(target);
    if (!held) return;
    if (options?.force !== true) {
      const refusal = removeRefusal(held);
      if (refusal !== undefined) throw new Error(refusal);
    }
    const removingActive = target === currentDid || target === loadedDid;
    if (removingActive) this.m.signedOut = true;
    await keys.forget(target);
    if (removingActive) await this.activate();
    await this.refreshSnapshot();
  }

  async markRecoverySaved(did?: string): Promise<void> {
    const keys = this.keysStore();
    const target = did ?? (await keys.load())?.did;
    if (!target) return;
    const held = await keys.get(target);
    if (!held) return;
    await keys.save({ ...held, saved: this.nowMs() }, (await keys.load())?.did === target);
    await this.refreshSnapshot();
  }

  private async exportForHandover(targetDid?: string): Promise<{
    readonly did: string;
    readonly secret: Uint8Array;
    readonly homeCity?: string;
    readonly vault?: Uint8Array;
    readonly name?: string;
  }> {
    const keys = this.keysStore();
    const raw = targetDid !== undefined ? await keys.get(targetDid) : ((await keys.load()) ?? (await keys.list())[0]);
    if (!raw) throw new Error(tId("There’s no identity on this device yet."));
    const current = await this.ensureVault(raw);
    const keysSvc = this.home.get("keys") as KeyService | undefined;
    const activeRing = keysSvc?.did() === current.did ? keysSvc.vaultKeyring?.() : undefined;
    const vault = activeRing ? encodeVaultKeyring(activeRing) : current.vault;
    const city = this.resolveCity();
    const homeCity = current.homeCity ?? (city !== "" ? city : undefined);
    return {
      did: current.did,
      secret: current.secret,
      ...(homeCity !== undefined ? { homeCity } : {}),
      ...(vault !== undefined ? { vault } : {}),
      ...(current.name !== undefined ? { name: current.name } : {}),
    };
  }

  private async fetchAuditLog(did: string, directory: string, fetchFn: typeof fetch): Promise<AuditEntry[]> {
    const res = await fetchFn(`${directory.replace(/\/$/, "")}/${did}/log/audit`);
    if (!res.ok) {
      throw new Error(
        res.status === 404
          ? tId("The directory doesn’t have this identity")
          : tId("The directory answered {status}", { status: res.status }),
      );
    }
    return (await res.json()) as AuditEntry[];
  }

  private async receiveLogin(options: ReceiveLoginOptions = {}): Promise<WhoamiView> {
    const host = this.resolveHost(options.host);
    const fetchFn = options.fetch ?? fetch;
    const directory = this.resolveDirectory();
    const dev = this.resolveDev();
    const code = await newLoginCode(host);
    const info = { url: code.url, roomUrl: code.roomUrl, until: this.nowMs() + (options.timeoutMs ?? CODE_MS) };
    options.onCode?.(info);
    this.home.emit("identity/login-code", info);

    const waitPromise = waitForSealed(code.roomUrl, {
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.intervalMs !== undefined ? { intervalMs: options.intervalMs } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      fetch: fetchFn,
    });
    let sealed: Uint8Array | undefined;
    if (options.signal !== undefined) {
      const signal = options.signal;
      if (signal.aborted) {
        throw new Error("Login handover cancelled.");
      }
      let onAbort: (() => void) | undefined;
      const abortedPromise = new Promise<undefined>((resolve) => {
        onAbort = () => resolve(undefined);
        signal.addEventListener("abort", onAbort, { once: true });
      });
      try {
        sealed = await Promise.race([waitPromise, abortedPromise]);
      } finally {
        if (onAbort) signal.removeEventListener("abort", onAbort);
      }
      if (signal.aborted) throw new Error("Login handover cancelled.");
    } else {
      sealed = await waitPromise;
    }
    if (!sealed) throw new Error("Login code expired before receiving key.");

    const bytes = await unsealKey(code, sealed);
    const epk = epkOf(sealed);
    const msg = bytes ? readKeyMessage(bytes) : undefined;
    if (!bytes || !epk || !msg) {
      bytes?.fill(0);
      throw new Error("Received login payload could not be opened.");
    }

    try {
      const current = (await this.keysStore().load())?.did;
      const comparison: ReceiveLoginComparison = {
        did: msg.did,
        checkNumber: spacedDigits(checkNumber(code.publicKey, epk)),
        replaces: current !== undefined && current !== msg.did,
      };
      if (options.confirm) {
        const accepted = await options.confirm(comparison);
        if (!accepted) throw new Error("Login handover cancelled.");
      }

      const resolver = this.resolverFor(directory, dev, options.fetch);
      const isCurrentZuKey = async (did: string, pub: string): Promise<boolean> => {
        if (await resolver.isCurrentKey(did, pub)) return true;
        const fresh = await resolver.identity(did, { check: true }).catch(() => undefined);
        return fresh ? fresh.keys.includes(pub) : false;
      };
      if (!(await keyBelongs(msg, isCurrentZuKey))) {
        throw new Error("Received key is not authorized for this DID in the directory.");
      }

      await this.commitActive({
        did: msg.did,
        secret: msg.key.slice(),
        ...(msg.home !== undefined ? { homeCity: msg.home } : {}),
        ...(msg.vault !== undefined ? { vault: msg.vault.slice() } : {}),
      });
      const who = await this.whoami();
      if (!who) throw new Error("Failed to activate received identity.");
      return who;
    } finally {
      bytes.fill(0);
    }
  }

  private async prepareGive(
    rawCode: string,
    options: { readonly did?: string | undefined; readonly fetch?: typeof fetch | undefined } = {},
  ): Promise<{
    readonly preview: GiveLoginPreview;
    readonly roomUrl: string;
    readonly sealed: Uint8Array;
  }> {
    const normalized = normalizeLoginCode(rawCode);
    if (!normalized) throw new Error("not a login code");
    const held = await this.exportForHandover(options.did);
    const { origin, publicKey } = readLoginCode(normalized);
    const site = new URL(origin).host;
    const fetchFn = options.fetch ?? fetch;
    const cityRes = await fetchFn(`${origin}/.well-known/pol-city`, { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
    const cityJson = cityRes?.ok ? ((await cityRes.json().catch(() => undefined)) as { name?: unknown } | undefined) : undefined;
    const cityName = typeof cityJson?.name === "string" && cityJson.name !== "" ? cityJson.name : undefined;

    const { roomUrl, sealed } = await sealKey(normalized, keyMessage(held.did, held.secret, held.homeCity, held.vault));
    const epk = epkOf(sealed);
    if (!epk) {
      sealed.fill(0);
      throw new Error("sealing gave no public key");
    }
    const preview: GiveLoginPreview = {
      did: held.did,
      site,
      city: cityName,
      name: held.name,
      checkNumber: spacedDigits(checkNumber(publicKey, epk)),
    };
    return { preview, roomUrl, sealed };
  }

  private async previewGiveLogin(
    rawCode: string,
    options: { readonly did?: string | undefined; readonly fetch?: typeof fetch | undefined } = {},
  ): Promise<GiveLoginPreview> {
    const { preview, sealed } = await this.prepareGive(rawCode, options);
    sealed.fill(0);
    return preview;
  }

  private async giveLogin(rawCode: string, options: GiveLoginOptions = {}): Promise<GiveLoginResult> {
    const { preview, roomUrl, sealed } = await this.prepareGive(rawCode, options);
    try {
      if (options.confirm) {
        const allowed = await options.confirm(preview);
        if (!allowed) throw new Error("Login handover cancelled.");
      }
      await postSealedWithRetry(roomUrl, sealed, { fetch: options.fetch, sleep: options.sleep });
      return {
        did: preview.did,
        site: preview.site,
        city: preview.city,
        checkNumber: preview.checkNumber,
      };
    } finally {
      sealed.fill(0);
    }
  }

  private async recoverLogin(
    account: string,
    recoveryKey: string,
    options: {
      readonly directory?: string | undefined;
      readonly dev?: boolean | undefined;
      readonly fetch?: typeof fetch | undefined;
    } = {},
  ): Promise<WhoamiView> {
    const rotation = readRecoveryKey(recoveryKey);
    if (!rotation) throw new Error("not a recovery key");
    const directory = this.resolveDirectory(options.directory);
    const dev = this.resolveDev(options.dev);
    const fetchFn = options.fetch ?? fetch;
    try {
      const target = accountOf(account);
      const did = target.startsWith("did:")
        ? target
        : target.includes(".")
          ? await resolveHandle(target, { fetch: fetchFn, dev })
          : await this.home.get("garden")?.find(target);
      if (!did) throw new Error(tId("No identity has this handle"));
      const recovered = await recoverWithKey(did, rotation, {
        log: (targetDid) => this.fetchAuditLog(targetDid, directory, fetchFn),
        submit: (targetDid, op) => submitOperation(directory, targetDid, op, fetchFn),
      });
      await this.commitActive(recovered);
      const who = await this.whoami();
      if (!who) throw new Error("Failed to activate recovered identity.");
      return who;
    } finally {
      rotation.secret.fill(0);
    }
  }

  private async claimHandle(input?: string | ClaimHandleInput): Promise<ClaimHandleResult> {
    const opts: ClaimHandleInput = typeof input === "string" ? { handle: input } : (input ?? {});
    const keys = this.keysStore();
    const held = await keys.load();
    if (!held) throw new Error(tId("There’s no identity on this device yet."));
    const rawHandle = opts.handle?.trim().toLowerCase();

    if (rawHandle !== undefined && rawHandle !== "" && !rawHandle.includes(".")) {
      if (!SITE_NAME.test(rawHandle)) {
        throw Object.assign(new Error(tId("2 to 32 characters: lowercase letters, numbers and hyphens")), { word: "bad" });
      }
      const city = this.resolveCity(opts.city);
      const store = this.home.get("store") as RecordClient | undefined;
      if (!store || city === "") throw new Error("No city store is configured to claim a city short name.");
      const current = await this.resolveGardenHandle(held.did, held, city);
      if (current.name === rawHandle) return "same";
      await store.write({ type: NAME_TYPE, key: rawHandle, to: city, body: {}, confirmed: true });
      if (current.name && current.name !== rawHandle) {
        await store.remove({ type: NAME_TYPE, key: current.name, to: city }).catch(() => undefined);
      }
      this.home.get("garden")?.forget(held.did);
      await keys.note(held.did, { city, name: rawHandle });
      this.home.emit("names/changed", held.did);
      await this.refreshSnapshot();
      return "claimed";
    }

    const directory = this.resolveDirectory(opts.directory);
    const dev = this.resolveDev();
    const fetchFn = opts.fetch ?? fetch;
    const resolver = this.resolverFor(directory, dev, opts.fetch);
    const targetHandle = rawHandle && rawHandle !== "" ? rawHandle : held.handle;
    const result = await claimPlcHandle({
      load: () => keys.load(),
      handle: async () => targetHandle,
      log: (did) => this.fetchAuditLog(did, directory, fetchFn),
      submit: (did, op) => submitOperation(directory, did, op, fetchFn),
      primary: async (did) => (await resolver.identity(did)).handles[0],
    });
    if ((result === "claimed" || result === "same") && targetHandle) {
      const city = this.resolveCity(opts.city);
      await keys.note(held.did, { ...(city !== "" ? { city } : {}), handle: targetHandle });
      await this.refreshSnapshot();
    }
    return result;
  }

  private async setProfile(input: SetProfileInput): Promise<WhoamiView> {
    const did = this.home.get("keys")?.did() ?? (await this.keysStore().load())?.did;
    const store = this.home.get("store") as RecordClient | undefined;
    const city = this.resolveCity(input.city);
    if (!store || !did || city === "") throw new Error(tId("There’s no identity on this device yet."));

    if (input.nickname !== undefined || input.avatar !== undefined) {
      const { hasOwn, base } = await loadStoredCard(store, city, did);
      let nextAvatar: CardAvatar | null | undefined;
      if (input.avatar === null) {
        nextAvatar = null;
      } else if (input.avatar !== undefined) {
        const files = this.home.get("files") as FileService | undefined;
        if (!files) throw new Error(tId("Couldn’t save avatar"));
        const kept = await files.put(input.avatar.bytes, input.avatar.mime);
        nextAvatar = { file: { hash: kept.cid, mime: kept.type, size: kept.size, blob: kept.ref } };
      }
      const next = buildCardBody(base, {
        ...(input.nickname !== undefined ? { name: cleanNickname(input.nickname) } : {}),
        ...(nextAvatar !== undefined ? { avatar: nextAvatar } : {}),
      });
      if (!hasRemainingCardFields(next)) {
        if (hasOwn) await store.remove({ type: CARD_TYPE, key: CARD_KEY, to: city });
      } else {
        await store.write({ type: CARD_TYPE, key: CARD_KEY, to: city, body: next });
      }
    }

    if (input.handle !== undefined) {
      await this.claimHandle({ handle: input.handle, city });
    } else {
      this.home.emit("names/changed", did);
      await this.refreshSnapshot();
    }

    const who = await this.whoami();
    if (!who) throw new Error(tId("There’s no identity on this device yet."));
    return who;
  }
}
