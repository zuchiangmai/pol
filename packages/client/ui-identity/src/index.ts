import type {} from "@pol/app-identity";
import { clockNow, Names } from "@pol/app-kit";
import { type Cell, cell, type Source } from "@pol/app-kit/source";
import { field, fields } from "@pol/boot/config";
import { type City, readCity } from "@pol/contract/city";
import { identityOf, type KeyringKv } from "@pol/contract/identity";
import { broadcastPodAccountChange, POD_ANCHOR_PREFIX, readPodAnchor, watchPodAccountChanges, writePodAnchor } from "@pol/contract/pod";
import type { FileService, LinkService, RecordClient } from "@pol/device";
import type {} from "@pol/garden/device";
import { domain } from "@pol/locale/words";
import type {} from "@pol/names";
import type {} from "@pol/pod";
import type { UiCityService } from "@pol/ui-city";
import type {} from "@pol/ui-layout";
import type {} from "@pol/upgrade/device";
import type { UpgradeModel } from "@pol/upgrade/model";
import {
  type AuditEntry,
  bodyCid,
  DidResolver,
  decode,
  deriveInitialVault,
  encode,
  encodeVaultKeyring,
  isValueMap,
  keyBelongs,
  newLoginCode,
  type PlcOperation,
  ROLE_TYPE,
  readKeyMessage,
  recordCid,
  resolveHandle,
  secretKeySigner,
  signRecord,
  submitOperation,
  type ValueMap,
  waitForSealed,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { sheetImage } from "./client/sheet.ts";
import { CARD_TYPE, type CreateModel, cleanNickname, createModel, unlockWith } from "./create.ts";
import { claimHandle } from "./handle.ts";
import { type Held, type Keys, keysHere } from "./keys.ts";
import { type Giver, giver, normalizeLoginCode, postSealedWithRetry, type Receiver, receiver } from "./link.ts";
import type { IdentityConfig } from "./model.ts";
import { type PersonModel, personModel } from "./person.ts";
import { type ProfileModel, profileModel } from "./profile.ts";
import { type RecoverModel, recoverModel } from "./recover.ts";
import { readSheet } from "./recovery.ts";
import {
  type ExportedHeld,
  type ListenMessages,
  type OpenerTarget,
  type SameGiver,
  type SameReceiver,
  sameGiver,
  sameReceiver,
} from "./same.ts";
import {
  isDegradedKv,
  type KeyringHint,
  markQuietBoot,
  purgeAccountStorage,
  readActiveKeyringDid,
  readExplicitKeyringHint,
  writeKeyringHint,
  writeKeyringReconcileHint,
} from "./start.ts";
import { VERSION } from "./version.ts";
import { lendRecoveryKey, upgradeSteps } from "./wire.ts";

export type { PreparedDraft } from "./create.ts";
export type { Held } from "./keys.ts";
export { normalizeLoginCode } from "./link.ts";
export type { AccountItem, Asked, IdentityConfig, LoginRefusal, Person, SameLogin, VerifiedCity } from "./model.ts";
export type { ProfileModel } from "./profile.ts";
export type { SameGiver, SameReceiver } from "./same.ts";

declare module "cordis" {
  interface Context {
    uiIdentity: UiIdentityService;
  }
  interface Events {
    "ui-identity/settled"(): void;
  }
}

const tId = domain("pol-identity");

const CITY_MS = 3000;

export class UiIdentityService extends Service {
  static readonly inject = ["uiCity", "layout", "slots"];
  static readonly Config = fields<IdentityConfig>({
    directory: field.string("http://127.0.0.1:4101"),
    dev: field.boolean(false),
    host: field.string(""),
  });
  static readonly about = {
    title: "Identity",
    summary: "Device identities: create, switch accounts, sign out, pair, and recover",
    version: VERSION,
  };

  readonly person: PersonModel;
  readonly profile: ProfileModel;
  readonly create: CreateModel;
  readonly receiver: Receiver;
  readonly giver: Giver;
  readonly sameGiver: SameGiver;
  readonly sameReceiver: SameReceiver;
  readonly recover: RecoverModel;
  readonly meOpen: Source<boolean>;
  readonly config: IdentityConfig;

  private readonly m: {
    readonly keys: Keys;
    readonly keyring: KeyringKv | undefined;
    readonly persistentKeyring: boolean;
    readonly me: Cell<boolean>;
    keyringHint: KeyringHint | undefined;
    keysReady: boolean;
    hydrating: boolean;
    disposed: boolean;
    bootDid: string | undefined;
    olds: boolean;
    resolvingOlds?: Promise<void> | undefined;
    isCurrentZuKey?: ((did: string, pub: string) => Promise<boolean>) | undefined;
    commitActiveIdentity?: ((held: Held) => Promise<void>) | undefined;
    upgrading: UpgradeModel | undefined;
    handedCode?: string | undefined;
    postRecords?: ((body: Uint8Array) => Promise<Uint8Array>) | undefined;
    cityDid?: string | undefined;
    pendingJoin?:
      | {
          readonly did: string;
          readonly city: string;
          readonly note: string;
          readonly latest: string | undefined;
          readonly cid: string;
          readonly packet: Uint8Array;
        }
      | undefined;
  };

  constructor(ctx: Context, config: IdentityConfig) {
    super(ctx, "uiIdentity");
    const city = ctx.uiCity as UiCityService;
    const host = config.host || (typeof location === "undefined" ? "" : location.origin);
    this.config = { ...config, host };
    const { directory, dev } = config;
    let own: DidResolver | undefined;
    const resolver = (): DidResolver => {
      const store = ctx.get("store") as RecordClient | undefined;
      if (store && typeof store.resolverFor === "function") {
        return store.resolverFor(directory, dev);
      }
      if (store?.resolver && store.directory.replace(/\/$/, "") === directory.replace(/\/$/, "")) {
        return store.resolver;
      }
      own ??= new DidResolver({ directory: directory.replace(/\/$/, ""), dev, refreshMs: 0 });
      return own;
    };
    const headless = ctx.get("identity");
    const keyring = headless ? headless.keyringKv() : ctx.bail("identity/keyring");
    const persistentKeyring = Boolean(keyring) || typeof indexedDB !== "undefined";
    const keys = headless ? headless.keysStore() : keyring ? keysHere(keyring) : keysHere();
    const me = cell(false);
    const initialStore = this.localStore();
    const initialHint = persistentKeyring ? readExplicitKeyringHint(initialStore) : undefined;
    const initialBootDid = initialHint === "active" && persistentKeyring ? readActiveKeyringDid(initialStore) : undefined;
    this.m = {
      keys,
      keyring,
      persistentKeyring,
      me,
      keyringHint: initialHint,
      keysReady: false,
      hydrating: initialBootDid !== undefined,
      disposed: false,
      bootDid: initialBootDid,
      olds: false,
      upgrading: undefined,
    };
    ctx.effect(
      () => () => {
        this.m.disposed = true;
      },
      "ui-identity.dispose",
    );
    this.meOpen = { getSnapshot: me.getSnapshot, subscribe: me.subscribe };
    const { load, get, list, save: rawSave, note, activate: rawActivate, deactivate: rawDeactivate, forget: rawForget } = keys;
    const syncHintFromKeyring = async (): Promise<void> => {
      try {
        const active = await load();
        if (active?.did) {
          this.writeHint("active", active.did);
          return;
        }
        const saved = await list();
        if (saved.length > 0) {
          this.writeHint("signed-out");
        } else if (!isDegradedKv(keyring)) {
          this.writeHint("empty");
        } else {
          this.m.keyringHint = undefined;
          this.m.keysReady = true;
          if (this.m.persistentKeyring) writeKeyringReconcileHint(this.localStore());
        }
      } catch {}
    };
    const save: Keys["save"] = async (held, activateAccount) => {
      const saved = this.readSavedAnchor(held.did);
      const anchor = held.homeCity !== undefined ? held.homeCity : saved !== undefined ? saved : city.did !== "" ? city.did : undefined;
      this.writeSavedAnchor(held.did, anchor);
      await rawSave(anchor !== undefined && held.homeCity === undefined ? { ...held, homeCity: anchor } : held, activateAccount);
      if (activateAccount !== false) this.writeHint("active", held.did);
      else if (this.readHint() === "empty") this.writeHint("signed-out");
    };
    const notifyActiveAccount = (did: string): void => {
      broadcastPodAccountChange({ activeDid: did });
    };
    const activate: Keys["activate"] = async (did) => {
      const ok = await rawActivate(did);
      if (ok) this.writeHint("active", did);
      return ok;
    };
    const deactivate: Keys["deactivate"] = async () => {
      await rawDeactivate();
      this.writeHint("signed-out");
    };
    const forget: Keys["forget"] = async (did) => {
      await rawForget(did);
      await syncHintFromKeyring();
    };
    const ensureVault = async (held: Held): Promise<Held> => {
      if (held.vault !== undefined || held.rotation === undefined) return held;
      const vault = await deriveInitialVault(held.did, held.rotation.secret);
      await note(held.did, { vault });
      return { ...held, vault };
    };
    const unlock = (did: string, secret: Uint8Array, vault?: Uint8Array, recoveryAge?: string): void =>
      unlockWith(ctx.get("keys"))(did, secret, vault, recoveryAge);
    const unlockIfCompatible = (did: string, secret: Uint8Array, vault?: Uint8Array, recoveryAge?: string): void => {
      if (this.m.bootDid === undefined || this.m.bootDid === did) unlock(did, secret, vault, recoveryAge);
    };

    const gardenFor = async (did: string): Promise<{ readonly name: string | null; readonly handle: string | null }> => {
      const garden = ctx.get("garden");
      const active = ctx.get("keys")?.did() === did;
      if (garden && active) {
        const mine = await garden.mine().catch(() => undefined);
        if (mine && (mine.name !== null || mine.handle !== undefined)) {
          return { name: mine.name ?? null, handle: mine.handle ?? null };
        }
      }
      const store = ctx.get("store") as RecordClient | undefined;
      if (store && active && city.did !== "") {
        const localNames = await Names.list(store, { by: did, to: city.did }).catch(() => []);
        const latestLocal = localNames.find((item) => item.by === did && item.key.trim() !== "");
        if (latestLocal) {
          const held = await get(did);
          const cityCached = held?.profiles?.[city.did];
          return { name: latestLocal.key.trim().toLowerCase(), handle: cityCached?.handle ?? held?.handle ?? null };
        }
      }
      if (!garden && !store) return { name: null, handle: null };
      const held = await get(did);
      const cityCached = city.did !== "" ? held?.profiles?.[city.did] : undefined;
      return {
        name: cityCached?.name ?? held?.name ?? null,
        handle: cityCached?.handle ?? held?.handle ?? null,
      };
    };

    const profile = profileModel({
      did: () => ctx.get("keys")?.did(),
      city: () => city.did,
      currentHandle: () => this.person.person.getSnapshot()?.name ?? null,
      store: () => ctx.get("store") as RecordClient | undefined,
      files: () => ctx.get("files") as FileService | undefined,
      garden: () => ctx.get("garden"),
      refresh: async () => {
        const active = ctx.get("keys")?.did();
        await this.person.refresh();
        if (active) ctx.emit("names/changed", active);
      },
    });
    this.profile = profile;

    this.person = personModel({
      load,
      get,
      list,
      save,
      note: (did, info) => note(did, city.did !== "" ? { city: city.did, ...info } : info),
      activate,
      deactivate,
      forget,
      purge: (did) => purgeAccountStorage(did),
      nickname: async (did) => (ctx.get("keys")?.did() === did ? (await profile.readCard(did)).nickname : null),
      avatar: async (did) => (ctx.get("keys")?.did() === did ? (await profile.readCard(did)).avatar : null),
      name: async (did) => (await gardenFor(did)).name,
      handle: async (did) => (await gardenFor(did)).handle,
      left: () => this.leave(),
    });
    const person = this.person;

    const commitActiveIdentity = async (held: Held): Promise<void> => {
      await save(held);
      unlockIfCompatible(held.did, held.secret, held.vault, held.recoveryAge);
      if (ctx.get("keys")?.did() === held.did) {
        void ctx
          .get("pod")
          ?.syncKeychain()
          .catch(() => undefined);
      }
      await person.readKeys();
      notifyActiveAccount(held.did);
    };

    const postRecords = async (body: Uint8Array): Promise<Uint8Array> => {
      const link = ctx.get("link") as LinkService | undefined;
      if (link) {
        const res = await link.request(
          "/.well-known/zu-recs",
          { method: "POST", headers: { "content-type": "application/cbor" }, body: body.slice() },
          { retry: true, always: true },
        );
        return new Uint8Array(await res.arrayBuffer());
      }
      const res = await fetch(`${host}/.well-known/zu-recs`, {
        method: "POST",
        headers: { "content-type": "application/cbor" },
        body: body.slice(),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    };
    this.m.postRecords = postRecords;
    this.m.cityDid = city.did;

    this.create = createModel({
      load,
      save,
      committed: notifyActiveAccount,
      person,
      garden: () => ctx.get("garden"),
      write: () => {
        const store = ctx.get("store") as RecordClient | undefined;
        return store ? (record) => store.write(record) : undefined;
      },
      postRecords,
      bootedDid: () => this.m.bootDid,
      seat: () =>
        (
          ctx.get("passport") as
            | { heldInvite?(city?: string): { readonly reserved?: { name: string; key: string; code: Uint8Array } } | undefined }
            | undefined
        )?.heldInvite?.(city.did)?.reserved,
      unlock,
      city: city.did,
      config: this.config,
    });

    const exportHeld = async (targetDid?: string): Promise<ExportedHeld | undefined> => {
      const raw = targetDid !== undefined ? await get(targetDid) : ((await load()) ?? (await list())[0]);
      if (!raw) return undefined;
      const current = await ensureVault(raw);
      const keysSvc = ctx.get("keys");
      const activeRing = keysSvc?.did() === current.did ? keysSvc.vaultKeyring?.() : undefined;
      const vault = activeRing ? encodeVaultKeyring(activeRing) : current.vault;
      const saved = this.readSavedAnchor(current.did);
      const homeCity =
        saved !== undefined ? saved : current.homeCity !== undefined ? current.homeCity : city.did !== "" ? city.did : undefined;
      return {
        did: current.did,
        secret: current.secret,
        ...(homeCity ? { homeCity } : {}),
        ...(vault ? { vault } : {}),
      };
    };

    const isCurrentZuKey = async (did: string, pub: string): Promise<boolean> => {
      if (await resolver().isCurrentKey(did, pub)) return true;
      const fresh = await resolver()
        .identity(did, { check: true })
        .catch(() => undefined);
      return fresh ? fresh.keys.includes(pub) : false;
    };
    this.m.isCurrentZuKey = isCurrentZuKey;
    this.m.commitActiveIdentity = commitActiveIdentity;

    const acceptKeyBytes = async (bytes: Uint8Array, expectedDid?: string): Promise<string | undefined> => {
      const msg = readKeyMessage(bytes, expectedDid);
      if (!msg || !(await keyBelongs(msg, isCurrentZuKey))) return undefined;
      await commitActiveIdentity({
        did: msg.did,
        secret: msg.key,
        ...(msg.home !== undefined ? { homeCity: msg.home } : {}),
        ...(msg.vault !== undefined ? { vault: msg.vault } : {}),
      });
      return msg.did;
    };

    this.receiver = receiver({
      newCode: () => newLoginCode(host),
      wait: (roomUrl, signal) => waitForSealed(roomUrl, { signal }),
      accept: async (bytes) => (await acceptKeyBytes(bytes)) !== undefined,
      current: async () => (await load())?.did,
    });

    this.giver = giver({
      held: () => exportHeld(),
      post: (roomUrl, sealed) => postSealedWithRetry(roomUrl, sealed),
      cachedName: () => {
        const snap = person.person.getSnapshot();
        return snap?.nickname || snap?.name || undefined;
      },
      cachedCityOf: (origin) => (origin === host ? city.city.getSnapshot().name || undefined : undefined),
      name: async () =>
        person.person.getSnapshot()?.nickname ?? (await ctx.get("garden")?.mine())?.name ?? (await load())?.name ?? undefined,
      cityOf: (origin) => (origin === host ? Promise.resolve(city.city.getSnapshot().name || undefined) : cityAt(origin)),
    });

    const handleOrigin = (handle: string): string =>
      dev && handle.endsWith(".localhost") ? `http://${handle}:${location.port}` : `https://${handle}`;
    const handleFetch: typeof fetch = (input, init) =>
      fetch(
        String(input).replace(/^https?:\/\/([^/]+\.localhost)\//, (_m, name: string) => `${handleOrigin(name)}/`),
        init,
      );

    const listenWindowMessages: ListenMessages = (handler) => {
      if (typeof addEventListener !== "function" || typeof removeEventListener !== "function") return () => {};
      const onMessage = (event: MessageEvent): void => {
        handler({ data: event.data, origin: event.origin, source: event.source });
      };
      addEventListener("message", onMessage);
      return () => removeEventListener("message", onMessage);
    };

    const readOpener = (): OpenerTarget | undefined => {
      const candidate: unknown = globalThis.window?.opener;
      if (
        typeof candidate === "object" &&
        candidate !== null &&
        "postMessage" in candidate &&
        typeof candidate.postMessage === "function"
      ) {
        return candidate as OpenerTarget;
      }
      return undefined;
    };

    this.sameGiver = sameGiver({
      dev,
      ownHost: host,
      isFramed: () => {
        try {
          return typeof window !== "undefined" && window.self !== window.top;
        } catch {
          return true;
        }
      },
      opener: readOpener,
      close: () => globalThis.close?.(),
      listen: listenWindowMessages,
      resolveIdentity: (did) => resolver().identity(did, { check: true }),
      accounts: async () => {
        await person.readKeys();
        const active = await load();
        return { activeDid: active?.did, items: person.accounts.getSnapshot() };
      },
      exportHeld: (did) => exportHeld(did),
    });

    this.sameReceiver = sameReceiver({
      dev,
      ownHost: host,
      devPort: typeof location === "undefined" ? "" : location.port,
      listen: listenWindowMessages,
      openWindow: (url) => globalThis.window?.open?.(url, "zu-login", "popup,width=480,height=660") ?? null,
      resolveIdentity: (did) => resolver().identity(did, { check: true }),
      resolveHandleDid: (handle, signal) =>
        resolveHandle(handle, {
          fetch: (input, init) => handleFetch(input, { ...init, signal }),
          dev,
        }),
      accept: acceptKeyBytes,
    });
    const log = async (did: string): Promise<AuditEntry[]> => {
      const res = await fetch(`${directory.replace(/\/$/, "")}/${did}/log/audit`);
      if (!res.ok)
        throw new Error(
          res.status === 404
            ? tId("The directory doesn’t have this identity")
            : tId("The directory answered {status}", { status: res.status }),
        );
      return (await res.json()) as AuditEntry[];
    };
    const submit = (did: string, op: PlcOperation): Promise<void> => submitOperation(directory, did, op);
    let claimedFor: string | null = null;
    const claim = (): void => {
      const p = person.person.getSnapshot();
      if (!p?.handle || (p.recovery !== "kept" && p.recovery !== "unsaved") || claimedFor === `${p.did} ${p.handle}`) return;
      claimedFor = `${p.did} ${p.handle}`;
      const handle = p.handle;
      const primary = async (did: string): Promise<string | undefined> => (await resolver().identity(did)).handles[0];
      void claimHandle({ load, handle: async () => handle, log, submit, primary }).catch(() => {
        claimedFor = null;
      });
    };
    person.person.subscribe(claim);
    this.recover = recoverModel({
      log,
      submit,
      resolveName: async (handle) =>
        handle.includes(".") ? resolveHandle(handle, { fetch: handleFetch, dev }) : ((await ctx.get("garden")?.find(handle)) ?? undefined),
      keep: (held) => commitActiveIdentity(held),
    });

    ctx.on("pod/anchor", (anchor) => {
      const activeDid = ctx.get("keys")?.did();
      if (activeDid) void note(activeDid, { homeCity: anchor });
    });

    ctx.on("keys/vault", (did, vault) => {
      void note(did, { vault });
    });

    ctx.on("keys/recovery-cleared", (did) => {
      void note(did, { recoveryAge: null });
    });

    let refreshingFromNames = false;
    ctx.on("names/changed", (changedDid) => {
      if (refreshingFromNames) return;
      const active = person.person.getSnapshot()?.did;
      if (!active || (changedDid !== "" && changedDid !== active)) return;
      refreshingFromNames = true;
      void person.refresh().finally(() => {
        refreshingFromNames = false;
      });
    });

    ctx.effect(
      () =>
        watchPodAccountChanges((ev) => {
          const effective = this.person.person.getSnapshot()?.did ?? this.ctx.get("keys")?.did() ?? this.m.bootDid ?? null;
          if (
            (ev.activeDid !== effective || (ev.purgedDid !== undefined && ev.purgedDid === this.m.bootDid)) &&
            typeof indexedDB !== "undefined" &&
            globalThis.location
          ) {
            markQuietBoot();
            globalThis.location.reload();
          }
        }),
      "ui-identity.account-sync",
    );

    this.m.upgrading = upgradeSteps(ctx, { city: city.did, directory, resolver, commit: commitActiveIdentity });
    lendRecoveryKey(ctx, load, get);
    ctx.on("link/state", (state) => {
      if (
        state === "up" &&
        !this.m.disposed &&
        this.m.keysReady &&
        this.m.keyringHint !== "active" &&
        this.m.keyringHint !== "signed-out" &&
        this.person.person.getSnapshot() === undefined &&
        this.person.accounts.getSnapshot().length === 0
      ) {
        void this.readOlds().then(() => {
          if (!this.m.disposed) this.toUpgrade();
        });
      }
    });
  }

  private localStore(): Storage | undefined {
    try {
      return globalThis.localStorage;
    } catch {
      return undefined;
    }
  }

  private readHint(): KeyringHint | undefined {
    if (!this.m.persistentKeyring) return this.m.keyringHint;
    const next = readExplicitKeyringHint(this.localStore());
    this.m.keyringHint = next;
    return next;
  }

  private writeHint(hint: KeyringHint, did?: string): void {
    this.m.keyringHint = hint;
    this.m.keysReady = true;
    if (this.m.persistentKeyring) writeKeyringHint(this.localStore(), hint, did);
  }

  private readSavedAnchor(did: string): string | undefined {
    try {
      const raw = this.localStore()?.getItem(`${POD_ANCHOR_PREFIX}${did}`)?.trim();
      if (raw === "none") return "";
      return readPodAnchor(did, this.localStore());
    } catch {
      return undefined;
    }
  }

  private writeSavedAnchor(did: string, anchor: string | undefined): void {
    if (anchor === "") {
      try {
        this.localStore()?.setItem(`${POD_ANCHOR_PREFIX}${did}`, "none");
      } catch {}
      return;
    }
    if (anchor) writePodAnchor(did, anchor, this.localStore());
  }

  private settleHydrating(): void {
    if (!this.m.hydrating) return;
    this.m.hydrating = false;
    if (!this.m.disposed) this.ctx.emit("ui-identity/settled");
  }

  async [Service.init](): Promise<void> {
    const hint = this.readHint();
    if (hint === "empty" || hint === "signed-out") {
      this.m.bootDid = undefined;
      this.m.keysReady = true;
      this.settleHydrating();
      void this.m.upgrading?.resume().catch((err: unknown) => this.ctx.logger("upgrade").debug(err));
      await this.readOlds();
      return;
    }
    const hintedDid = hint === "active" && this.m.persistentKeyring ? readActiveKeyringDid(this.localStore()) : undefined;
    if (hintedDid !== undefined) {
      this.m.bootDid = hintedDid;
      this.m.hydrating = true;
      void this.hydrateKeys(hintedDid);
      return;
    }
    this.settleHydrating();
    await this.hydrateKeys(undefined);
  }

  private async hydrateKeys(hintedDid: string | undefined): Promise<void> {
    try {
      let unlocked: Held | undefined;
      let loadOk = false;
      try {
        unlocked = await this.m.keys.load();
        loadOk = true;
      } catch {
        loadOk = false;
      }
      if (this.m.disposed) return;
      if (!loadOk) {
        if (hintedDid === undefined) this.m.bootDid = undefined;
        this.m.keysReady = false;
        void this.m.upgrading?.resume().catch((err: unknown) => this.ctx.logger("upgrade").debug(err));
        await this.readOlds();
        return;
      }
      if (hintedDid === undefined) this.m.bootDid = unlocked?.did;
      if (unlocked) {
        this.writeHint("active", unlocked.did);
        const storage = this.localStore();
        if (storage && unlocked.homeCity !== undefined) {
          let existingAnchor: string | null = null;
          try {
            existingAnchor = storage.getItem(`${POD_ANCHOR_PREFIX}${unlocked.did}`);
          } catch {}
          if (existingAnchor === null) this.writeSavedAnchor(unlocked.did, unlocked.homeCity);
        }
        const hydrated = await (unlocked.vault === undefined && unlocked.rotation !== undefined
          ? deriveInitialVault(unlocked.did, unlocked.rotation.secret).then(async (vault) => {
              await this.m.keys.note(unlocked.did, { vault });
              return { ...unlocked, vault };
            })
          : Promise.resolve(unlocked));
        if (this.m.disposed) return;
        this.m.hydrating = false;
        const kernelKeys = this.ctx.get("keys");
        if (kernelKeys) {
          kernelKeys.load(identityOf(hydrated.did, hydrated.secret, hydrated.vault, hydrated.recoveryAge));
        } else {
          this.ctx.emit("ui-identity/settled");
        }
        if (hydrated.vault !== undefined && (hintedDid === undefined || hydrated.did === hintedDid)) {
          void this.ctx
            .get("pod")
            ?.syncKeychain()
            .catch(() => undefined);
        }
      }
      void this.m.upgrading?.resume().catch((err: unknown) => this.ctx.logger("upgrade").debug(err));
      let readOk = false;
      await this.person.readKeys().then(
        () => {
          readOk = true;
        },
        () => undefined,
      );
      if (this.m.disposed) return;
      if (unlocked) {
        this.m.olds = false;
        this.m.keysReady = true;
        return;
      }
      await this.readOlds();
      if (this.m.disposed) return;
      if (this.person.person.getSnapshot() !== undefined) {
        this.m.keysReady = true;
        return;
      }
      if (readOk) {
        const savedCount = this.person.accounts.getSnapshot().length;
        const degraded = isDegradedKv(this.m.keyring);
        if (savedCount > 0) {
          this.writeHint("signed-out");
          if (hintedDid !== undefined && typeof indexedDB !== "undefined" && globalThis.location) {
            markQuietBoot();
            globalThis.location.reload();
          }
        } else if (!degraded) {
          this.writeHint("empty");
          if (hintedDid !== undefined && typeof indexedDB !== "undefined" && globalThis.location) {
            markQuietBoot();
            globalThis.location.reload();
          }
        }
      }
    } finally {
      this.settleHydrating();
    }
  }

  load(): Promise<Held | undefined> {
    return this.m.keys.load();
  }

  listHeld(): Promise<Held[]> {
    return this.m.keys.list();
  }

  leave(): void {
    this.m.me.set(false);
    if (typeof indexedDB !== "undefined" && globalThis.location && typeof history !== "undefined") {
      history.replaceState(null, "", "/");
    } else {
      this.ctx.layout.go("/", { replace: true });
    }
    markQuietBoot();
    globalThis.location?.reload();
  }

  enter(address = "/"): void {
    this.m.me.set(false);
    const active = this.person.person.getSnapshot()?.did;
    if (typeof indexedDB !== "undefined" && active !== this.m.bootDid && globalThis.location && typeof history !== "undefined") {
      history.replaceState(null, "", address);
      markQuietBoot();
      globalThis.location.reload();
      return;
    }
    this.ctx.layout.go(address, { replace: true });
  }

  bootedDid(): string | undefined {
    return this.m.bootDid;
  }

  hydrating(): boolean {
    return this.m.hydrating;
  }

  async saveNickname(rawNickname: string): Promise<void> {
    const nick = cleanNickname(rawNickname);
    if (nick === "") return;
    const held = await this.m.keys.load();
    const city = this.m.cityDid;
    if (!held || !city) return;
    const store = this.ctx.get("store") as RecordClient | undefined;
    const post = this.m.postRecords;
    if (this.m.bootDid !== undefined && this.m.bootDid !== held.did && post) {
      const body: ValueMap = { name: nick, bio: "", links: [] };
      const bCid = bodyCid(body);
      const header = await signRecord(
        { by: held.did, to: city, type: CARD_TYPE, key: "card", at: clockNow(this.ctx.get("clock")), body: bCid },
        secretKeySigner(held.secret),
      );
      await post(encode({ recs: [header], blocks: { [bCid.toString()]: body } }).slice()).catch(() => undefined);
    } else if (store && this.ctx.get("keys")?.did() === held.did) {
      await this.profile.saveNickname(nick).catch(() => undefined);
      return;
    }
    await this.person.refresh();
  }

  private standingInTown(town: City | undefined, did: string): "visitor" | "waiting" | "resident" {
    if (!town) return "visitor";
    if (town.state.residents.has(did)) return "resident";
    for (const r of [...town.chain].reverse()) {
      if (r.header.type !== ROLE_TYPE || r.body?.who !== did || r.body.kind !== "resident") continue;
      return r.header.by === did && r.body.ok === true ? "waiting" : "visitor";
    }
    return "visitor";
  }

  async standingDirect(): Promise<"none" | "visitor" | "waiting" | "resident"> {
    const held = await this.m.keys.load();
    const store = this.ctx.get("store") as RecordClient | undefined;
    const city = this.m.cityDid;
    if (!held || !store || !city) return "visitor";
    try {
      return this.standingInTown(await readCity(store, city), held.did);
    } catch {
      return "visitor";
    }
  }

  async joinDirect(note?: string, admitMode: "open" | "manual" = "manual"): Promise<"none" | "visitor" | "waiting" | "resident"> {
    const held = await this.m.keys.load();
    const store = this.ctx.get("store") as RecordClient | undefined;
    const post = this.m.postRecords;
    const city = this.m.cityDid;
    if (!held || !post || !city) return "none";
    const cleanNote = note?.trim().slice(0, 200) ?? "";

    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await this.ctx
          .get("sync")
          ?.now({ to: city, type: "city/*" })
          .catch(() => undefined);
      }
      const town = store ? await readCity(store, city).catch(() => undefined) : undefined;
      const currentStanding = this.standingInTown(town, held.did);
      if (currentStanding === "resident" || currentStanding === "waiting") {
        this.m.pendingJoin = undefined;
        return currentStanding;
      }
      const latestCid = town?.chain.at(-1)?.cid;
      const latestStr = latestCid?.toString();
      let pending = this.m.pendingJoin;
      if (!pending || pending.did !== held.did || pending.city !== city || pending.note !== cleanNote || pending.latest !== latestStr) {
        const body: ValueMap = {
          who: held.did,
          kind: "resident",
          ok: true,
          ...(cleanNote !== "" ? { note: cleanNote } : {}),
        };
        const bCid = bodyCid(body);
        const joinAt = clockNow(this.ctx.get("clock"));
        const header = await signRecord(
          {
            by: held.did,
            to: city,
            type: ROLE_TYPE,
            key: `join-${joinAt}`,
            at: joinAt,
            body: bCid,
            ...(latestCid ? { prev: [latestCid] } : {}),
          },
          secretKeySigner(held.secret),
        );
        pending = {
          did: held.did,
          city,
          note: cleanNote,
          latest: latestStr,
          cid: recordCid(header).toString(),
          packet: encode({ recs: [header], blocks: { [bCid.toString()]: body } }).slice(),
        };
        this.m.pendingJoin = pending;
      }
      const raw = await post(pending.packet.slice());
      const answer = decode(raw);
      const stat = isValueMap(answer) && isValueMap(answer.stat) ? answer.stat[pending.cid] : undefined;
      if (stat === "ok" || stat === "want") {
        this.m.pendingJoin = undefined;
        return admitMode === "open" ? "resident" : "waiting";
      }
      this.m.pendingJoin = undefined;
      if (stat === "stale" && attempt === 0) continue;
      throw new Error(typeof stat === "string" ? stat : "join refused");
    }
    throw new Error("join refused");
  }

  login(): void {
    this.ctx.layout.go("/receive");
  }

  giveCode(code: string): boolean {
    const normalized = normalizeLoginCode(code);
    if (!normalized) return false;
    this.m.handedCode = normalized;
    this.ctx.layout.go("/give");
    return true;
  }

  takeHandedCode(): string | undefined {
    const code = this.m.handedCode;
    this.m.handedCode = undefined;
    return code;
  }

  signup(): void {
    this.ctx.layout.go("/new");
  }

  async makePreparedCard(
    draft: { readonly did: string; readonly recoveryKey: string },
    handle?: string,
  ): Promise<{ readonly blob: Blob; readonly fileName: string }> {
    const site = this.config.host ? new URL(this.config.host).host : "zuzalu";
    const cityLabel = (
      (this.ctx.get("uiCity") as { city?: Source<{ name?: string }> } | undefined)?.city?.getSnapshot().name || site
    ).trim();
    const tKernel = domain("kernel");
    const blob = await sheetImage({
      city: cityLabel,
      site,
      name: handle ? `@${handle.replace(/^@/, "")}` : null,
      did: draft.did,
      key: draft.recoveryKey,
      date: new Date(),
      words: {
        title: tId("Recovery sheet"),
        account: tId("Account"),
        key: tKernel("Recovery key"),
        warning: tId("Use it to get your identity back on a new device. Anyone who has it can use your identity. Never send it to anyone."),
      },
    });
    const cleanHandle = handle?.replace(/^@/, "").trim();
    const fileName = `${tId("Recovery sheet")}-${cityLabel}-${cleanHandle || draft.did.slice(-6)}.png`;
    return { blob, fileName };
  }

  async claimWithNewPassport(name: string, recoveryKey: string, nickname?: string): Promise<string> {
    await this.create.make(name, undefined, false, nickname);
    await this.person.confirm(recoveryKey);
    return this.person.person.getSnapshot()?.did ?? (await this.load())?.did ?? "";
  }

  async signInWithKey(account: string, key: string): Promise<string> {
    const tKernel = domain("kernel");
    const wrong = this.recover.check(account, key);
    if (wrong === "no-key") throw new Error(tKernel("Enter your recovery key."));
    if (wrong === "bad-key") throw new Error(tKernel("One character in the recovery key is wrong. Check it."));
    if (wrong === "no-account") throw new Error(tKernel("Enter the account."));
    await this.recover.recover(account, key);
    return (await this.load())?.did ?? "";
  }

  async signInWithSheet(file: Blob): Promise<string> {
    const { readImage } = await import("@pol/qr");
    const raw = await readImage(file).catch(() => undefined);
    const parsed = raw ? readSheet(raw) : undefined;
    if (!parsed) throw new Error(tId("Couldn’t find a recovery sheet QR code in this image."));
    await this.recover.recover(parsed.did, parsed.key);
    return parsed.did;
  }

  openMe(): void {
    this.m.me.set(true);
    if (this.readHint() === "signed-out" && this.person.accounts.getSnapshot().length === 0) {
      void this.person.readKeys().catch(() => undefined);
    }
  }

  closeMe(): void {
    this.m.me.set(false);
  }

  canSkipBootKeyRead(): boolean {
    return this.m.keysReady && (this.m.keyringHint === "empty" || this.m.keyringHint === "signed-out");
  }

  olds(then?: () => void): boolean {
    const was = this.m.olds;
    void this.readOlds().then(() => {
      if (this.m.olds !== was) then?.();
    });
    return was;
  }

  toUpgrade(): boolean {
    const layout = this.ctx.get("layout");
    if (
      !layout ||
      !this.m.keysReady ||
      this.m.keyringHint === "active" ||
      this.m.keyringHint === "signed-out" ||
      this.person.person.getSnapshot() !== undefined ||
      this.person.accounts.getSnapshot().length > 0 ||
      !this.m.olds ||
      !upgradePage(this.ctx)
    ) {
      return false;
    }
    const at = layout.panelInfo.getSnapshot();
    if (at.activePanelId !== DESK || at.from === "/upgrade") return false;
    layout.go("/upgrade", { replace: true });
    return true;
  }

  private readOlds(): Promise<void> {
    this.m.resolvingOlds ??= this.runReadOlds().finally(() => {
      this.m.resolvingOlds = undefined;
    });
    return this.m.resolvingOlds;
  }

  private async runReadOlds(): Promise<void> {
    const upgrade = this.ctx.get("upgrade");
    if (!upgrade) {
      this.m.olds = false;
      return;
    }
    const olds = await upgrade.listOld().catch(() => []);
    if (this.m.disposed) return;
    if (olds.length === 0) {
      this.m.olds = false;
      return;
    }
    if (typeof upgrade.resolveOld !== "function") {
      this.m.olds = true;
      return;
    }
    if (
      this.m.keyringHint === "signed-out" ||
      this.person.person.getSnapshot() !== undefined ||
      this.person.accounts.getSnapshot().length > 0
    ) {
      this.m.olds = false;
      return;
    }
    const checkKey = this.m.isCurrentZuKey;
    const commit = this.m.commitActiveIdentity;
    if (!checkKey || !commit) {
      this.m.olds = false;
      return;
    }
    const cityDid = this.m.cityDid ?? "";
    let hasUnupgraded = false;
    for (const old of olds) {
      const verdict = await upgrade.resolveOld(cityDid, old, checkKey).catch(() => ({ state: "unknown" as const }));
      if (this.m.disposed) return;
      if (verdict.state === "restore") {
        this.m.olds = false;
        await commit({ did: verdict.did, secret: verdict.secret });
        if (this.m.disposed) return;
        void this.m.upgrading?.resume().catch((err: unknown) => this.ctx.logger("upgrade").debug(err));
        if (
          this.m.bootDid !== verdict.did &&
          typeof indexedDB !== "undefined" &&
          typeof indexedDB.open === "function" &&
          globalThis.location
        ) {
          const at = this.ctx.get("layout")?.panelInfo.getSnapshot();
          if (at?.path === "/upgrade" && typeof history !== "undefined") {
            history.replaceState(null, "", "/");
          }
          markQuietBoot();
          globalThis.location.reload();
        }
        return;
      }
      if (verdict.state === "unupgraded") hasUnupgraded = true;
    }
    this.m.olds = hasUnupgraded;
  }
}

export const UPGRADE = "upgrade";

const DESK = "shell.home";

export const upgradePage = (ctx: Context): boolean => ctx.slots.entriesOfSlot("main").some((entry) => entry.options.key === UPGRADE);

async function cityAt(origin: string): Promise<string | undefined> {
  const res = await fetch(`${origin}/.well-known/pol-city`, { signal: AbortSignal.timeout(CITY_MS) }).catch(() => undefined);
  const body = res?.ok ? ((await res.json().catch(() => undefined)) as { name?: unknown } | undefined) : undefined;
  return typeof body?.name === "string" && body.name !== "" ? body.name : undefined;
}

export default UiIdentityService;
