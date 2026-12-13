import { defineCommands, refused, type Schema, s } from "@pol/app-kit";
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
  readonly verify: { readonly limit?: number; readonly cursor?: string };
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
  readonly verify: VaultCheckResult & { readonly nextCursor?: string };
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

const MAX = Number.MAX_SAFE_INTEGER;
const { object: obj, optional: opt, string: str, oneOf: one } = s;
const bool = s.boolean();
const scopeOpt = opt(s.doc(one("mine", "all"), "Export your own records or all records available on this device"));
const carBytes = s.doc(s.bytes(200_000_000), "CAR or JSON archive bytes, up to 200 MB");
const passOpt = opt(s.doc(str(256), "Passphrase for the encrypted archive"));
const notFound = () => refused("not_found", "Record Not Found", "id", "Run vault.status.");

const folderStatusSchema = one("unsupported", "idle", "needs-permission", "syncing", "active", "error");

const wordValueSchema: Schema<string | number> = {
  is: (v): v is string | number => typeof v === "string" || (typeof v === "number" && Number.isFinite(v)),
  field: { type: "any" },
};

const wordsSchema = obj({
  s: str(MAX),
  values: opt(s.record(wordValueSchema)),
});

const vaultRefusalSchema = obj({
  id: str(),
  why: str(MAX),
  words: opt(wordsSchema),
});

const vaultEntryDetailSchema = obj({
  id: str(),
  ref: str(),
  title: str(MAX),
  at: s.int(),
  bytes: s.int(),
  rows: s.array(obj({ label: str(), value: str(MAX) }), MAX),
  json: str(MAX),
});

const vaultFailedSchema = obj({
  id: str(),
  type: str(),
  why: str(MAX),
});

function paginateFailed(
  all: VaultCheckResult["failed"],
  args: { readonly limit?: number; readonly cursor?: string },
): { readonly failed: VaultCheckResult["failed"]; readonly nextCursor?: string } {
  const raw = args.cursor?.trim() ?? "";
  if (args.limit === undefined && raw === "") return { failed: all };
  let start = 0;
  if (raw !== "") {
    const idx = all.findIndex((item) => item.id === raw);
    if (idx >= 0) {
      start = idx + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(raw);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
  const failed = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  if (start + failed.length >= all.length) return { failed };
  const last = failed.at(-1)?.id ?? "";
  const nextCursor = last !== "" && all.filter((item) => item.id === last).length === 1 ? last : String(start + failed.length);
  return { failed, nextCursor };
}

export function vaultCommands(ops: VaultCommandOps) {
  return defineCommands<Args, Ret>(
    {
      status: {
        doc: "Local vault counts and folder status.",
        effect: "read",
        ret: obj({
          me: str(),
          seals: bool,
          cityDid: str(),
          cityName: str(),
          entries: s.int(),
          records: s.int(),
          mediaCached: s.int(),
          mediaMissing: s.int(),
          deviceItems: s.int(),
          folderStatus: folderStatusSchema,
          folderDidDir: str(),
        }),
        async run() {
          return { ok: true, data: statusOf(await ops.snapshot(), ops.folderSnapshot()) };
        },
      },
      exportCar: {
        doc: "Export vault as CAR bytes.",
        effect: "read",
        args: obj({
          scope: scopeOpt,
          includeFiles: opt(s.doc(bool, "Include file contents in the archive")),
          includeLocalData: opt(s.doc(bool, "Include device-only data in the archive")),
          passphrase: passOpt,
        }),
        ret: obj({ bytes: s.bytes(MAX), byteLength: s.int() }),
        async run(args) {
          const bytes = concatAll(await ops.exportCar(args));
          return { ok: true as const, data: { bytes, byteLength: bytes.byteLength } };
        },
      },
      exportReadable: {
        doc: "Export vault as readable JSON.",
        effect: "read",
        args: obj({ scope: scopeOpt }),
        ret: obj({ json: str(MAX) }),
        async run({ scope }) {
          return { ok: true as const, data: { json: await ops.exportReadable(scope ?? "mine") } };
        },
      },
      previewArchive: {
        doc: "Preview CAR or JSON archive bytes.",
        effect: "read",
        args: obj({ bytes: carBytes }),
        ret: obj({
          totalItems: s.int(),
          syncCount: s.int(),
          localOnlyCount: s.int(),
          cityName: str(),
          needsPassphrase: bool,
        }),
        nextStep: "Pass valid archive.",
        async run({ bytes }) {
          return { ok: true as const, data: await ops.previewArchive(bytes) };
        },
      },
      importCar: {
        doc: "Import CAR or JSON archive bytes.",
        effect: "write",
        args: obj({ bytes: carBytes, syncToCity: opt(s.doc(bool, "Sync imported records to the city")), passphrase: passOpt }),
        ret: obj({
          format: one("car", "records-json", "disk"),
          recordsKept: s.int(),
          recordsHeld: s.int(),
          blobsKept: s.int(),
          blobsHeld: s.int(),
          localItemsRestored: s.int(),
          syncedRecords: s.int(),
          localOnlyRecords: s.int(),
          needsPassphrase: bool,
          refused: s.array(vaultRefusalSchema, MAX),
        }),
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
        args: obj({
          limit: opt(s.doc(s.int(), "Maximum number of items to return")),
          cursor: opt(s.doc(str(256), "Pagination cursor from a previous call")),
        }),
        ret: obj({
          passed: s.int(),
          unchecked: s.int(),
          failed: s.array(vaultFailedSchema, MAX),
          nextCursor: opt(str()),
        }),
        async run(args) {
          const checked = await ops.verifyAll();
          const page = paginateFailed(checked.failed, args);
          return {
            ok: true as const,
            data: {
              passed: checked.passed,
              unchecked: checked.unchecked,
              failed: page.failed,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        },
      },
      inspect: {
        doc: "Inspect vault entry or raw record.",
        effect: "read",
        args: obj({
          id: s.doc(s.text(512), "Vault entry ID, or record CID for a raw lookup"),
          raw: opt(s.doc(bool, "Read the underlying record instead of the vault entry")),
        }),
        ret: obj({ entry: opt(vaultEntryDetailSchema), json: str(MAX) }),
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
        args: obj({
          action: s.doc(
            one("hostSpace", "pinFiles", "recover", "pushPortable"),
            "Check host storage, fetch files, recover data or upload portable records",
          ),
        }),
        ret: obj({
          action: str(),
          fetched: opt(s.int()),
          stillMissing: opt(s.int()),
          before: opt(s.int()),
          after: opt(s.int()),
          queuedRecords: opt(s.int()),
          queuedFiles: opt(s.int()),
        }),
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
        args: obj({
          cityDid: opt(s.doc(str(128), "DID of the city whose cache to clear")),
          space: opt(s.doc(str(64), "Local space to clear together with type")),
          type: opt(s.doc(str(128), "Record type to clear from the local space")),
        }),
        ret: obj({ removed: s.int() }),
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
        args: obj({
          action: s.doc(one("connect", "reconnect", "sync", "disconnect"), "Connect, refresh or disconnect the local mirror folder"),
        }),
        ret: obj({ status: folderStatusSchema }),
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
