import { defineCommands, refused, s } from "@pol/app-kit";
import type { PodFolderSnapshot } from "@pol/contract/pod";
import { concatAll } from "@pol/zu";
import type {
  VaultCheckResult,
  VaultEntryDetail,
  VaultExportOptions,
  VaultExportScope,
  VaultImportOptions,
  VaultImportPreview,
  VaultImportResult,
  VaultRotateResult,
  VaultSnapshot,
} from "./model.ts";

interface VaultCommandOps {
  snapshot(): VaultSnapshot | Promise<VaultSnapshot>;
  folderSnapshot(): PodFolderSnapshot;
  readHostSpace(): Promise<void>;
  recoverFromHost(): Promise<{ readonly before: number; readonly after: number }>;
  pinMissingFiles(): Promise<{ readonly fetched: number; readonly stillMissing: number }>;
  exportCar(options?: VaultExportOptions): Promise<readonly Uint8Array[]>;
  exportReadable(scope?: VaultExportScope): Promise<string>;
  previewArchive(bytes: Uint8Array): Promise<VaultImportPreview>;
  importArchive(bytes: Uint8Array, options?: VaultImportOptions): Promise<VaultImportResult>;
  syncPortableToCity(): Promise<{ readonly queuedRecords: number; readonly queuedFiles: number }>;
  clearLocalType(space: string, type: string): Promise<number>;
  clearCityCache(cityDid: string): Promise<number>;
  inspectRecord(id: string): Promise<unknown>;
  inspectEntry(id: string): Promise<VaultEntryDetail | undefined>;
  verifyAll(): Promise<VaultCheckResult>;
  rotateKey(): Promise<VaultRotateResult>;
  connectFolder(): Promise<void>;
  reconnectFolder(): Promise<void>;
  syncFolderNow(): Promise<void>;
  disconnectFolder(): Promise<void>;
}

const statusOf = (snap: VaultSnapshot, folder: PodFolderSnapshot) => ({
  me: snap.me,
  seals: snap.seals,
  cityDid: snap.cityDid,
  cityName: snap.cityName,
  entries: snap.entries.length,
  records: snap.rings.public.mine + snap.rings.public.v02Mine + snap.rings.self.records,
  mediaCached: snap.media.cachedCount,
  mediaMissing: snap.media.missingCount,
  deviceItems: snap.rings.device.totalItems,
  folderStatus: folder.status,
  folderDidDir: folder.didDir,
});

interface Args {
  readonly status: Readonly<Record<string, never>>;
  readonly exportCar: {
    readonly scope?: VaultExportScope;
    readonly includeFiles?: boolean;
    readonly includeLocalData?: boolean;
    readonly passphrase?: string;
  };
  readonly exportReadable: { readonly scope?: VaultExportScope };
  readonly previewArchive: { readonly bytes: Uint8Array };
  readonly importCar: { readonly bytes: Uint8Array; readonly syncToCity?: boolean; readonly passphrase?: string };
  readonly rotateKey: Readonly<Record<string, never>>;
  readonly verify: Readonly<Record<string, never>>;
  readonly inspect: { readonly id: string; readonly raw?: boolean };
  readonly sync: { readonly action: "hostSpace" | "pinFiles" | "recover" | "pushPortable" };
  readonly clear: { readonly cityDid?: string; readonly space?: string; readonly type?: string };
  readonly folder: { readonly action: "connect" | "reconnect" | "sync" | "disconnect" };
}

interface Ret {
  readonly status: ReturnType<typeof statusOf>;
  readonly exportCar: { readonly bytes: Uint8Array; readonly byteLength: number };
  readonly exportReadable: { readonly json: string };
  readonly previewArchive: VaultImportPreview;
  readonly importCar: VaultImportResult;
  readonly rotateKey: VaultRotateResult;
  readonly verify: VaultCheckResult;
  readonly inspect: { readonly entry?: VaultEntryDetail; readonly json: string };
  readonly sync: {
    readonly action: string;
    readonly fetched?: number;
    readonly stillMissing?: number;
    readonly before?: number;
    readonly after?: number;
    readonly queuedRecords?: number;
    readonly queuedFiles?: number;
  };
  readonly clear: { readonly removed: number };
  readonly folder: { readonly status: PodFolderSnapshot["status"] };
}

const { object: obj, optional: opt, string: str, oneOf: one } = s;
const bool = s.boolean();
const scopeOpt = opt(one("mine", "all"));
const carBytes = s.bytes(200_000_000);
const passOpt = opt(str(256));
const notFound = () => refused("not_found", "Record Not Found", "id", "Run vault.status.");

export function vaultCommands(ops: VaultCommandOps) {
  return defineCommands<Args, Ret>(
    {
      status: {
        doc: "Local vault counts and folder status.",
        effect: "read",
        async run() {
          return { ok: true, data: statusOf(await ops.snapshot(), ops.folderSnapshot()) };
        },
      },
      exportCar: {
        doc: "Export vault as CAR bytes.",
        effect: "read",
        args: obj({ scope: scopeOpt, includeFiles: opt(bool), includeLocalData: opt(bool), passphrase: passOpt }),
        ret: obj({ bytes: s.bytes(), byteLength: s.int() }),
        async run(args) {
          const bytes = concatAll(await ops.exportCar(args));
          return { ok: true as const, data: { bytes, byteLength: bytes.byteLength } };
        },
      },
      exportReadable: {
        doc: "Export vault as readable JSON.",
        effect: "read",
        args: obj({ scope: scopeOpt }),
        async run({ scope }) {
          return { ok: true as const, data: { json: await ops.exportReadable(scope ?? "mine") } };
        },
      },
      previewArchive: {
        doc: "Preview CAR or JSON archive bytes.",
        effect: "read",
        args: obj({ bytes: carBytes }),
        nextStep: "Pass valid archive.",
        async run({ bytes }) {
          return { ok: true as const, data: await ops.previewArchive(bytes) };
        },
      },
      importCar: {
        doc: "Import CAR or JSON archive bytes.",
        effect: "write",
        args: obj({ bytes: carBytes, syncToCity: opt(bool), passphrase: passOpt }),
        nextStep: "Verify archive.",
        async run({ bytes, syncToCity, passphrase }) {
          return {
            ok: true as const,
            data: await ops.importArchive(bytes, {
              ...(syncToCity !== undefined ? { syncToCity } : {}),
              ...(passphrase !== undefined ? { passphrase } : {}),
            }),
          };
        },
      },
      rotateKey: {
        doc: "Rotate personal vault keyring.",
        effect: "write",
        confirm: true,
        ret: obj({ currentKv: s.int(), versions: s.int() }),
        nextStep: "Unlock identity with vault keyring.",
        async run() {
          return { ok: true as const, data: await ops.rotateKey() };
        },
      },
      verify: {
        doc: "Verify local vault records.",
        effect: "read",
        async run() {
          return { ok: true as const, data: await ops.verifyAll() };
        },
      },
      inspect: {
        doc: "Inspect vault entry or raw record.",
        effect: "read",
        args: obj({ id: s.text(512), raw: opt(bool) }),
        nextStep: "Verify ID.",
        async run({ id, raw }) {
          if (raw) {
            const rec = await ops.inspectRecord(id);
            return rec === undefined ? notFound() : { ok: true, data: { json: JSON.stringify(rec) } };
          }
          const entry = await ops.inspectEntry(id);
          return entry ? { ok: true, data: { entry, json: entry.json } } : notFound();
        },
      },
      sync: {
        doc: "Sync vault with city host.",
        effect: "write",
        args: obj({ action: one("hostSpace", "pinFiles", "recover", "pushPortable") }),
        nextStep: "Check host.",
        async run({ action }) {
          if (action === "hostSpace") {
            await ops.readHostSpace();
            return { ok: true, data: { action } };
          }
          if (action === "pinFiles") return { ok: true, data: { action, ...(await ops.pinMissingFiles()) } };
          if (action === "recover") return { ok: true, data: { action, ...(await ops.recoverFromHost()) } };
          return { ok: true, data: { action, ...(await ops.syncPortableToCity()) } };
        },
      },
      clear: {
        doc: "Clear city cache or local type.",
        effect: "write",
        args: obj({ cityDid: opt(str(128)), space: opt(str(64)), type: opt(str(128)) }),
        nextStep: "Verify cityDid or space/type.",
        async run({ cityDid, space, type }) {
          if (cityDid) return { ok: true as const, data: { removed: await ops.clearCityCache(cityDid) } };
          if (space && type) return { ok: true as const, data: { removed: await ops.clearLocalType(space, type) } };
          return refused("invalid", "Specify cityDid or space and type.", undefined, "Pass target.");
        },
      },
      folder: {
        doc: "Control local disk mirror folder.",
        effect: "write",
        args: obj({ action: one("connect", "reconnect", "sync", "disconnect") }),
        nextStep: "Grant directory access.",
        async run({ action }) {
          if (action === "connect") await ops.connectFolder();
          else if (action === "reconnect") await ops.reconnectFolder();
          else if (action === "sync") await ops.syncFolderNow();
          else await ops.disconnectFolder();
          return { ok: true as const, data: { status: ops.folderSnapshot().status } };
        },
      },
    },
    { nextStep: "Retry." },
  );
}

export type VaultCommands = ReturnType<typeof vaultCommands>;
