import { type ActionOutcome, actionErrorOf, defineCommands, s } from "@pol/app-kit";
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

interface VaultStatusOutput {
  readonly me: string;
  readonly seals: boolean;
  readonly cityDid: string;
  readonly cityName: string;
  readonly entries: number;
  readonly records: number;
  readonly mediaCached: number;
  readonly mediaMissing: number;
  readonly deviceItems: number;
  readonly folderStatus: PodFolderSnapshot["status"];
  readonly folderDidDir: string;
}

interface VaultCommandArgs {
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

interface VaultCommandRet {
  readonly status: VaultStatusOutput;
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

const wrap = async <T>(fn: () => Promise<T>, nextStep: string): Promise<ActionOutcome<T>> => {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const base = actionErrorOf(err);
    return { ok: false, error: { ...base, nextStep: base.nextStep ?? nextStep } };
  }
};

const notFound = (): ActionOutcome<never> => ({
  ok: false,
  error: { code: "not_found", field: "id", retryable: false, messageKey: "Record Not Found", nextStep: "Run vault.status." },
});

export function vaultCommands(ops: VaultCommandOps) {
  return defineCommands<VaultCommandArgs, VaultCommandRet>({
    status: {
      doc: "Local vault counts and folder status.",
      effect: "read",
      run: () =>
        wrap(async () => {
          const snap = await ops.snapshot();
          const folder = ops.folderSnapshot();
          return {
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
          };
        }, "Retry."),
    },
    exportCar: {
      doc: "Export vault as CAR bytes.",
      effect: "read",
      args: obj({ scope: scopeOpt, includeFiles: opt(bool), includeLocalData: opt(bool), passphrase: passOpt }),
      ret: obj({ bytes: s.bytes(), byteLength: s.int() }),
      run: (args) =>
        wrap(async () => {
          const bytes = concatAll(await ops.exportCar(args));
          return { bytes, byteLength: bytes.byteLength };
        }, "Retry."),
    },
    exportReadable: {
      doc: "Export vault as readable JSON.",
      effect: "read",
      args: obj({ scope: scopeOpt }),
      run: ({ scope }) => wrap(async () => ({ json: await ops.exportReadable(scope ?? "mine") }), "Retry."),
    },
    previewArchive: {
      doc: "Preview CAR or JSON archive bytes.",
      effect: "read",
      args: obj({ bytes: carBytes }),
      run: ({ bytes }) => wrap(() => ops.previewArchive(bytes), "Pass valid archive."),
    },
    importCar: {
      doc: "Import CAR or JSON archive bytes.",
      effect: "write",
      args: obj({ bytes: carBytes, syncToCity: opt(bool), passphrase: passOpt }),
      run: ({ bytes, syncToCity, passphrase }) =>
        wrap(
          () =>
            ops.importArchive(bytes, {
              ...(syncToCity !== undefined ? { syncToCity } : {}),
              ...(passphrase !== undefined ? { passphrase } : {}),
            }),
          "Verify archive.",
        ),
    },
    rotateKey: {
      doc: "Rotate personal vault keyring.",
      effect: "write",
      confirm: true,
      ret: obj({ currentKv: s.int(), versions: s.int() }),
      run: () => wrap(() => ops.rotateKey(), "Unlock identity with vault keyring."),
    },
    verify: {
      doc: "Verify local vault records.",
      effect: "read",
      run: () => wrap(() => ops.verifyAll(), "Retry."),
    },
    inspect: {
      doc: "Inspect vault entry or raw record.",
      effect: "read",
      args: obj({ id: s.text(512), raw: opt(bool) }),
      async run({ id, raw }): Promise<ActionOutcome<VaultCommandRet["inspect"]>> {
        try {
          if (raw) {
            const rec = await ops.inspectRecord(id);
            return rec === undefined ? notFound() : { ok: true, data: { json: JSON.stringify(rec) } };
          }
          const entry = await ops.inspectEntry(id);
          return entry ? { ok: true, data: { entry, json: entry.json } } : notFound();
        } catch (err) {
          const base = actionErrorOf(err);
          return { ok: false, error: { ...base, nextStep: base.nextStep ?? "Verify ID." } };
        }
      },
    },
    sync: {
      doc: "Sync vault with city host.",
      effect: "write",
      args: obj({ action: one("hostSpace", "pinFiles", "recover", "pushPortable") }),
      run: ({ action }) =>
        wrap(async () => {
          if (action === "hostSpace") {
            await ops.readHostSpace();
            return { action };
          }
          if (action === "pinFiles") return { action, ...(await ops.pinMissingFiles()) };
          if (action === "recover") return { action, ...(await ops.recoverFromHost()) };
          return { action, ...(await ops.syncPortableToCity()) };
        }, "Check host."),
    },
    clear: {
      doc: "Clear city cache or local type.",
      effect: "write",
      args: obj({ cityDid: opt(str(128)), space: opt(str(64)), type: opt(str(128)) }),
      async run({ cityDid, space, type }): Promise<ActionOutcome<VaultCommandRet["clear"]>> {
        if (cityDid) return wrap(async () => ({ removed: await ops.clearCityCache(cityDid) }), "Verify cityDid.");
        if (space && type) return wrap(async () => ({ removed: await ops.clearLocalType(space, type) }), "Verify space/type.");
        return {
          ok: false,
          error: { code: "invalid", retryable: false, messageKey: "Specify cityDid or space and type.", nextStep: "Pass target." },
        };
      },
    },
    folder: {
      doc: "Control local disk mirror folder.",
      effect: "write",
      args: obj({ action: one("connect", "reconnect", "sync", "disconnect") }),
      run: ({ action }) =>
        wrap(async () => {
          if (action === "connect") await ops.connectFolder();
          else if (action === "reconnect") await ops.reconnectFolder();
          else if (action === "sync") await ops.syncFolderNow();
          else await ops.disconnectFolder();
          return { status: ops.folderSnapshot().status };
        }, "Grant directory access."),
    },
  });
}

export type VaultCommands = ReturnType<typeof vaultCommands>;
