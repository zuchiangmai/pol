import { Names } from "@pol/app-kit";
import { type Cell, cell, type Source } from "@pol/app-kit/source";
import { field, fields } from "@pol/boot/config";
import { type City, readCity } from "@pol/contract/city";
import { identityOf, type KeyringKv } from "@pol/contract/identity";
import { POD_ANCHOR_PREFIX, readPodAnchor, watchPodAccountChanges, writePodAnchor } from "@pol/contract/pod";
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
  postSealed,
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
import { CARD_TYPE, type CreateModel, cleanNickname, createModel, unlockWith } from "./create.ts";
import { claimHandle } from "./handle.ts";
import { type Held, type Keys, keysHere } from "./keys.ts";
import { type Giver, giver, normalizeLoginCode, type Receiver, receiver } from "./link.ts";
import type { IdentityConfig } from "./model.ts";
import { type PersonModel, personModel } from "./person.ts";
import { type ProfileModel, profileModel } from "./profile.ts";
import { type RecoverModel, recoverModel } from "./recover.ts";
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

export type { Held } from "./keys.ts";
export { normalizeLoginCode } from "./link.ts";
export type { AccountItem, Asked, IdentityConfig, LoginRefusal, Person, SameLogin, VerifiedCity } from "./model.ts";
export type { ProfileModel } from "./profile.ts";
export type { SameGiver, SameReceiver } from "./same.ts";

declare module "cordis" {
  interface Context {
    uiIdentity: UiIdentityService;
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
  static readonly about = { title: "身份", summary: "本机的身份：新建、多账户切换、退出、连接、找回", version: VERSION };

  /** The active person on this device, their recovery key state, and the keyring's saved accounts. */
  readonly person: PersonModel;
  /** Profile actions for editing display nickname, avatar (`site/card`), and `@handle` (`garden/name`). */
  readonly profile: ProfileModel;
  /** 新建身份. */
  readonly create: CreateModel;
  /** 登录 with a device that holds the identity: this device's code. */
  readonly receiver: Receiver;
  /** 连接新设备: the identity handed to a new device's code. */
  readonly giver: Giver;
  /** 同机跨城交出身份 (/login). */
  readonly sameGiver: SameGiver;
  /** 同机从已登录的其他城邦登录 (/receive/city). */
  readonly sameReceiver: SameReceiver;
  /** 使用恢复密钥登录. */
  readonly recover: RecoverModel;
  /** Whether 「我」's sheet is open (the desktop's avatar opens it). */
  readonly meOpen: Source<boolean>;
  /** The config, with the page's own origin as `host`. */
  readonly config: IdentityConfig;

  private readonly m: {
    readonly keys: Keys;
    readonly keyring: KeyringKv | undefined;
    readonly persistentKeyring: boolean;
    readonly me: Cell<boolean>;
    keyringHint: KeyringHint | undefined;
    keysReady: boolean;
    disposed: boolean;
    /** Which DID this page's stores were booted for (undefined when booted as a visitor). */
    bootDid: string | undefined;
    /** Whether V0.2 left an identity on this origin, as last read. */
    olds: boolean;
    /** The upgrade's table of steps, resumed once the keys are loaded in [Service.init]. */
    upgrading: UpgradeModel | undefined;
    /** A login code scanned elsewhere (such as 护照's ScanSheet) and handed to /give. */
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
      if (store?.resolver && store.directory === directory) return store.resolver;
      own ??= new DidResolver({ directory, dev, refreshMs: 0 });
      return own;
    };
    const keyring = ctx.bail("identity/keyring");
    const persistentKeyring = Boolean(keyring) || typeof indexedDB !== "undefined";
    const keys = keyring ? keysHere(keyring) : keysHere();
    const me = cell(false);
    this.m = {
      keys,
      keyring,
      persistentKeyring,
      me,
      keyringHint: undefined,
      keysReady: false,
      disposed: false,
      bootDid: undefined,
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
      await rawSave(held, activateAccount);
      if (activateAccount !== false) this.writeHint("active", held.did);
      else if (this.readHint() === "empty") this.writeHint("signed-out");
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

    const readSavedAnchor = (did: string): string | undefined => this.readSavedAnchor(did);
    const writeSavedAnchor = (did: string, anchor: string | undefined): void => this.writeSavedAnchor(did, anchor);
    const personSave: Keys["save"] = async (held, activateAccount) => {
      const saved = readSavedAnchor(held.did);
      const anchor = held.homeCity !== undefined ? held.homeCity : saved !== undefined ? saved : city.did !== "" ? city.did : undefined;
      writeSavedAnchor(held.did, anchor);
      await save(anchor !== undefined && held.homeCity === undefined ? { ...held, homeCity: anchor } : held, activateAccount);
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
      save: personSave,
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
      person,
      garden: () => ctx.get("garden"),
      write: () => {
        const store = ctx.get("store") as RecordClient | undefined;
        return store ? (record) => store.write(record) : undefined;
      },
      postRecords,
      bootedDid: () => this.m.bootDid,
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
      const saved = readSavedAnchor(current.did);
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

    const acceptKeyBytes = async (bytes: Uint8Array, expectedDid?: string): Promise<string | undefined> => {
      const msg = readKeyMessage(bytes, expectedDid);
      if (!msg || !(await keyBelongs(msg, isCurrentZuKey))) return undefined;
      const saved = readSavedAnchor(msg.did);
      const anchor = msg.home ?? (saved !== undefined ? saved : city.did !== "" ? city.did : undefined);
      writeSavedAnchor(msg.did, anchor);
      await save({
        did: msg.did,
        secret: msg.key,
        ...(anchor !== undefined ? { homeCity: anchor } : {}),
        ...(msg.vault !== undefined ? { vault: msg.vault } : {}),
      });
      unlockIfCompatible(msg.did, msg.key, msg.vault);
      if (ctx.get("keys")?.did() === msg.did) {
        void ctx
          .get("pod")
          ?.syncKeychain()
          .catch(() => undefined);
      }
      await person.readKeys();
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
      post: (roomUrl, sealed) => postSealed(roomUrl, sealed),
      name: async () => (await ctx.get("garden")?.mine())?.name ?? (await load())?.name ?? undefined,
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
      if (!res.ok) throw new Error(res.status === 404 ? tId("目录里没有这个身份") : tId("目录回答 {status}", { status: res.status }));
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
      keep: async (held) => {
        const saved = readSavedAnchor(held.did);
        const anchor = held.homeCity !== undefined ? held.homeCity : saved !== undefined ? saved : city.did !== "" ? city.did : undefined;
        writeSavedAnchor(held.did, anchor);
        await save(anchor !== undefined && held.homeCity === undefined ? { ...held, homeCity: anchor } : held);
        unlockIfCompatible(held.did, held.secret, held.vault, held.recoveryAge);
        if (ctx.get("keys")?.did() === held.did) {
          void ctx
            .get("pod")
            ?.syncKeychain()
            .catch(() => undefined);
        }
        await person.readKeys();
      },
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

    this.m.upgrading = upgradeSteps(ctx, { city: city.did, directory, resolver, save: personSave, readKeys: () => person.readKeys() });
    lendRecoveryKey(ctx, load, get);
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

  async [Service.init](): Promise<void> {
    const hint = this.readHint();
    if (hint === "empty" || hint === "signed-out") {
      this.m.bootDid = undefined;
      this.m.keysReady = true;
      void this.m.upgrading?.resume().catch((err: unknown) => this.ctx.logger("upgrade").debug(err));
      await this.readOlds();
      return;
    }
    const hintedDid = hint === "active" && this.m.persistentKeyring ? readActiveKeyringDid(this.localStore()) : undefined;
    if (hintedDid !== undefined) {
      this.m.bootDid = hintedDid;
      void this.hydrateKeys(hintedDid);
      return;
    }
    await this.hydrateKeys(undefined);
  }

  private async hydrateKeys(hintedDid: string | undefined): Promise<void> {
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
      this.ctx.get("keys")?.load(identityOf(hydrated.did, hydrated.secret, hydrated.vault, hydrated.recoveryAge));
      if (hydrated.vault !== undefined && (hintedDid === undefined || hydrated.did === hintedDid)) {
        void this.ctx
          .get("pod")
          ?.syncKeychain()
          .catch(() => undefined);
      }
    }
    void this.m.upgrading?.resume().catch((err: unknown) => this.ctx.logger("upgrade").debug(err));
    let readOk = false;
    await Promise.all([
      this.person.readKeys().then(
        () => {
          readOk = true;
        },
        () => undefined,
      ),
      this.readOlds(),
    ]);
    if (this.m.disposed) return;
    if (unlocked) {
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
  }

  /** The active account's keys on this origin; undefined while signed out or with no identity here. */
  load(): Promise<Held | undefined> {
    return this.m.keys.load();
  }

  /** Every account held in this origin's keyring, ordered with the active/most recent first. */
  listHeld(): Promise<Held[]> {
    return this.m.keys.list();
  }

  /**
   * After signing out, switching accounts, or removing the active account: closes any open sheet, moves to the
   * desktop, and reloads the page so every store and app mounts for the new active account (or a clean new-user
   * visitor view when signed out).
   */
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

  /**
   * Moves to `address` after creating or signing into an identity; in a browser whose stores were booted for a
   * different account (or as a visitor), updates the URL silently and reloads once at `address` without flashing a
   * pre-reload SPA transition.
   */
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

  /** The account DID the page's stores were booted for (undefined when booted as a signed-out visitor). */
  bootedDid(): string | undefined {
    return this.m.bootDid;
  }

  /** Saves or updates the active account's display nickname (`site/card`) in this city without dropping existing card fields. */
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
        { by: held.did, to: city, type: CARD_TYPE, key: "card", at: Date.now(), body: bCid },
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

  /** How the active keyring account stands in this city when `ctx.keys` still holds an earlier booted account. */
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

  /** Signs and delivers a `city/role` join directly with the active keyring account when `ctx.store` belongs to another account. */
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
        const header = await signRecord(
          {
            by: held.did,
            to: city,
            type: ROLE_TYPE,
            key: `join-${Date.now()}`,
            at: Date.now(),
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

  /** Takes someone to 登录 (/receive). */
  login(): void {
    this.ctx.layout.go("/receive");
  }

  /** Hands a scanned or pasted login code to 连接新设备 (/give), returning false when it is not one. */
  giveCode(code: string): boolean {
    const normalized = normalizeLoginCode(code);
    if (!normalized) return false;
    this.m.handedCode = normalized;
    this.ctx.layout.go("/give");
    return true;
  }

  /** Consumes any login code handed to /give by another scanner (such as 护照's ScanSheet). */
  takeHandedCode(): string | undefined {
    const code = this.m.handedCode;
    this.m.handedCode = undefined;
    return code;
  }

  /** Takes someone to 注册 (/new). */
  signup(): void {
    this.ctx.layout.go("/new");
  }

  /** Opens 「我」's sheet (the desktop's avatar). */
  openMe(): void {
    this.m.me.set(true);
    if (this.readHint() === "signed-out" && this.person.accounts.getSnapshot().length === 0) {
      void this.person.readKeys().catch(() => undefined);
    }
  }

  /** Closes 「我」's sheet. */
  closeMe(): void {
    this.m.me.set(false);
  }

  /** True when boot resolved an authoritative empty or signed-out keyring hint so `/` can skip opening the keyring. */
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

  private async readOlds(): Promise<void> {
    const upgrade = this.ctx.get("upgrade");
    this.m.olds = upgrade ? (await upgrade.listOld().catch(() => [])).length > 0 : false;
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
