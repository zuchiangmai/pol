import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import type { Storage } from "@pol/host";
import { asArray, asObject } from "@pol/svc-kit";
import { Cid, DRISL, decode, RAW, resolvePath, toHex } from "@pol/zu";
import { CACHE_DIRECTORY_SIGNATURE, MAX_CACHE_DIRECTORY_TAG_BYTES, shouldSkipPortableWorkspaceFile } from "rakazo-computer";
import { classifyRecordScope } from "./record-scope.ts";
import { isPrivateRecordType, type KeptBlobRef } from "./tools.ts";

const WORKSPACE_CID_MIN_BYTES = 65_536;
export const MAX_WORKSPACE_TRANSFER_BYTES = 104_857_600;
const CID_MANIFEST_REL_PATH = ".pol/cid-files.json";
const ARCHIVE_EXCLUDED_DIRS = new Set([".pytest_cache", ".mypy_cache", ".ruff_cache"]);

function isExcludedWorkspaceArchivePath(rel: string, isDir: boolean): boolean {
  if (rel === ".pol/plugins.json" || rel.endsWith("/.pol/plugins.json")) return true;
  if (isDir && ARCHIVE_EXCLUDED_DIRS.has(posix.basename(rel))) return true;
  return shouldSkipPortableWorkspaceFile(rel, isDir);
}

function isTaggedCacheDirSync(absDir: string): boolean {
  const tagPath = join(absDir, "CACHEDIR.TAG");
  if (!existsSync(tagPath)) return false;
  try {
    const tagStat = lstatSync(tagPath);
    if (!tagStat.isFile() || tagStat.size >= MAX_CACHE_DIRECTORY_TAG_BYTES) return false;
    return readFileSync(tagPath).subarray(0, CACHE_DIRECTORY_SIGNATURE.length).toString("utf8") === CACHE_DIRECTORY_SIGNATURE;
  } catch {
    return false;
  }
}

interface WorkspaceCidFileEntry {
  readonly path: string;
  readonly cid: string;
  readonly sha256: string;
  readonly size: number;
  readonly mode: number;
}

export interface SandboxTransferEndpoint {
  readonly mode: "pull" | "push";
  readonly url: string;
  readonly token: string;
  readonly expectedSha256?: string;
  readonly targetSubdir?: string;
}

function sanitizeTransferSubdir(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("..") || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(trimmed)) {
    throw new Error(`invalid transfer targetSubdir: ${raw}`);
  }
  return trimmed;
}

export function sha256HexOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function rawCidFromSha256Hex(sha256Hex: string): Cid {
  const clean = sha256Hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error("invalid sha256 hex digest");
  }
  const digest = Buffer.from(clean, "hex");
  const raw = new Uint8Array(36);
  raw.set([1, RAW, 0x12, 32], 0);
  raw.set(digest, 4);
  return Cid.fromBytes(raw);
}

export function normalizeWorkspaceRelPath(rawPath: string): string {
  const trimmed = rawPath
    .trim()
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  if (!trimmed || trimmed === "." || trimmed.includes("\u0000")) {
    throw new Error("invalid workspace relative path");
  }
  const normalized = posix.normalize(trimmed);
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("/") ||
    normalized.startsWith("../") ||
    normalized.includes("/../")
  ) {
    throw new Error(`workspace path "${rawPath}" escapes /workspace`);
  }
  return normalized;
}

function isExternalizableWorkspacePath(relPath: string): boolean {
  return relPath !== ".pi" && !relPath.startsWith(".pi/") && relPath !== ".pol" && !relPath.startsWith(".pol/");
}

export function readHostBlobBytes(storage: Storage | undefined, cid: Cid): Uint8Array | undefined {
  if (!storage) return undefined;
  if (cid.codec === DRISL) {
    return storage.block(cid);
  }
  try {
    const file = join(storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
    if (!existsSync(file)) return undefined;
    return new Uint8Array(readFileSync(file));
  } catch {
    return undefined;
  }
}

export function inspectHostBlobAccess(
  storage: Storage | undefined,
  asker: string,
  owner: string,
  cid: Cid,
): {
  readonly exists: boolean;
  readonly authorizedByRecord: boolean;
  readonly deniedByForeignRecord: boolean;
} {
  const bytes = readHostBlobBytes(storage, cid);
  if (!storage || !bytes) {
    return { exists: false, authorizedByRecord: false, deniedByForeignRecord: false };
  }
  let sawPublic = false;
  let sawReadable = false;
  let sawForeignRestricted = false;

  for (const holder of storage.blobHolders(cid)) {
    for (const ref of holder.referring(cid)) {
      const top = resolvePath(holder.atPath(ref.type, ref.key), storage.lookup).current[0];
      if (!top?.cid.equals(ref.cid) || top.header.body === null) continue;
      if (isPrivateRecordType(top.header.type)) {
        if (holder.did === asker || holder.did === owner) {
          sawReadable = true;
        } else {
          sawForeignRestricted = true;
        }
        continue;
      }
      const bodyBytes = holder.getBody(top.header.body);
      let bodyObj: Record<string, unknown> | undefined;
      if (bodyBytes) {
        try {
          bodyObj = asObject(decode(bodyBytes));
        } catch {
          bodyObj = undefined;
        }
      }
      const classified = classifyRecordScope({
        by: holder.did,
        type: top.header.type,
        ...(bodyObj ? { body: bodyObj } : {}),
      });
      if (classified.readers === "public") {
        sawPublic = true;
      } else if (classified.readers.has(asker) || classified.readers.has(owner)) {
        sawReadable = true;
      } else {
        sawForeignRestricted = true;
      }
    }
  }

  const authorizedByRecord = sawPublic || sawReadable;
  const deniedByForeignRecord = !authorizedByRecord && sawForeignRestricted;
  return { exists: true, authorizedByRecord, deniedByForeignRecord };
}

export function writeFallbackHostBlob(storage: Storage, bytes: Uint8Array): KeptBlobRef {
  const cid = Cid.of(RAW, bytes);
  const target = join(storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
  if (!existsSync(target)) {
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.tmp.${Math.random().toString(16).slice(2)}`;
    writeFileSync(tmp, bytes, { mode: 0o444 });
    renameSync(tmp, target);
  }
  return { cid: cid.toString(), size: bytes.byteLength };
}

function writeTarOctal(header: Buffer, offset: number, width: number, value: number): void {
  const digits = Math.max(0, Math.floor(value))
    .toString(8)
    .padStart(width - 1, "0");
  header.write(digits.slice(-(width - 1)), offset, width - 1, "ascii");
  header[offset + width - 1] = 0;
}

function buildTarHeader(name: string, mode: number, size: number, mtimeSec: number, typeflag: string, linkname = ""): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, "utf8");
  writeTarOctal(header, 100, 8, mode & 0o7777);
  writeTarOctal(header, 108, 8, 0);
  writeTarOctal(header, 116, 8, 0);
  writeTarOctal(header, 124, 12, size);
  writeTarOctal(header, 136, 12, mtimeSec);
  header.fill(0x20, 148, 156);
  header[156] = typeflag.charCodeAt(0);
  if (linkname) header.write(linkname, 157, 100, "utf8");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i] ?? 0;
  header.write(sum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function appendTarEntry(
  chunks: Buffer[],
  entryPath: string,
  mode: number,
  mtimeSec: number,
  typeflag: string,
  payload?: Buffer,
  linkname = "",
): void {
  if (Buffer.byteLength(entryPath, "utf8") > 99 || Buffer.byteLength(linkname, "utf8") > 99) {
    if (Buffer.byteLength(linkname, "utf8") > 99) {
      const longLink = Buffer.from(`${linkname}\0`, "utf8");
      chunks.push(buildTarHeader("././@LongLink", 0o644, longLink.length, 0, "K"));
      chunks.push(longLink);
      const pad = (512 - (longLink.length % 512)) % 512;
      if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
    }
    if (Buffer.byteLength(entryPath, "utf8") > 99) {
      const longName = Buffer.from(`${entryPath}\0`, "utf8");
      chunks.push(buildTarHeader("././@LongLink", 0o644, longName.length, 0, "L"));
      chunks.push(longName);
      const pad = (512 - (longName.length % 512)) % 512;
      if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
    }
  }
  const size = payload ? payload.length : 0;
  chunks.push(buildTarHeader(entryPath, mode, size, mtimeSec, typeflag, linkname));
  if (payload && size > 0) {
    chunks.push(payload);
    const pad = (512 - (size % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
  }
}

function packFilteredWorkspaceTar(
  rootDir: string,
  excludedRelPaths: ReadonlySet<string>,
  injectedFiles: readonly {
    readonly relPath: string;
    readonly bytes: Uint8Array;
    readonly mode?: number;
  }[] = [],
): Buffer {
  const chunks: Buffer[] = [];
  const emittedDirs = new Set<string>();
  const nowSec = Math.floor(Date.now() / 1000);

  const walk = (absDir: string, relPrefix: string): void => {
    const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(absDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (excludedRelPaths.has(rel) || rel === CID_MANIFEST_REL_PATH) continue;
      const stat = lstatSync(full);
      if (isExcludedWorkspaceArchivePath(rel, stat.isDirectory())) continue;
      if (stat.isDirectory() && isTaggedCacheDirSync(full)) continue;
      const mtimeSec = Math.floor(stat.mtimeMs / 1000);
      if (stat.isDirectory()) {
        emittedDirs.add(rel);
        appendTarEntry(chunks, `./${rel}/`, stat.mode || 0o755, mtimeSec, "5");
        walk(full, rel);
      } else if (stat.isSymbolicLink()) {
        appendTarEntry(chunks, `./${rel}`, 0o777, mtimeSec, "2", undefined, readlinkSync(full));
      } else if (stat.isFile()) {
        appendTarEntry(chunks, `./${rel}`, stat.mode || 0o644, mtimeSec, "0", readFileSync(full));
      }
    }
  };

  if (existsSync(rootDir)) {
    walk(rootDir, "");
  }

  for (const extra of injectedFiles) {
    const cleanRel = normalizeWorkspaceRelPath(extra.relPath);
    const parts = cleanRel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join("/");
      if (!emittedDirs.has(parent)) {
        emittedDirs.add(parent);
        appendTarEntry(chunks, `./${parent}/`, 0o755, nowSec, "5");
      }
    }
    appendTarEntry(chunks, `./${cleanRel}`, extra.mode ?? 0o600, nowSec, "0", Buffer.from(extra.bytes));
  }

  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}

interface ParsedTarEntry {
  readonly relPath: string;
  readonly typeflag: string;
  readonly mode: number;
  readonly data: Uint8Array;
  readonly linkname: string;
}

function readTarString(buf: Uint8Array): string {
  const zero = buf.indexOf(0);
  const slice = zero >= 0 ? buf.subarray(0, zero) : buf;
  return Buffer.from(slice).toString("utf8");
}

function readTarNumber(field: Uint8Array): number {
  const first = field[0] ?? 0;
  if ((first & 0x80) !== 0) {
    let val = 0;
    for (let i = 1; i < field.length; i++) {
      val = val * 256 + (field[i] ?? 0);
    }
    return val;
  }
  const raw = readTarString(field).trim();
  if (raw === "") return 0;
  if (!/^[0-7]+$/.test(raw)) throw new Error("invalid tar octal field");
  return Number.parseInt(raw, 8);
}

function parsePaxRecords(buf: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  let pos = 0;
  while (pos < buf.byteLength) {
    if (buf[pos] === 0) break;
    const space = buf.indexOf(0x20, pos);
    if (space < 0) break;
    const len = Number.parseInt(Buffer.from(buf.subarray(pos, space)).toString("ascii"), 10);
    if (!Number.isFinite(len) || len <= space - pos || pos + len > buf.byteLength) break;
    const end = buf[pos + len - 1] === 0x0a ? pos + len - 1 : pos + len;
    const rec = Buffer.from(buf.subarray(space + 1, end)).toString("utf8");
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    pos += len;
  }
  return out;
}

function parseWorkspaceTar(tarBytes: Uint8Array): ParsedTarEntry[] {
  if (tarBytes.byteLength < 512 || tarBytes.byteLength % 512 !== 0) {
    throw new Error("invalid tar archive size");
  }
  const entries: ParsedTarEntry[] = [];
  let offset = 0;
  let nextLongName: string | undefined;
  let nextLongLink: string | undefined;
  let paxPath: string | undefined;
  let paxLink: string | undefined;

  while (offset + 512 <= tarBytes.byteLength) {
    const header = tarBytes.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const expectedChk = readTarNumber(header.subarray(148, 156));
    let unsignedSum = 0;
    let signedSum = 0;
    for (let i = 0; i < 512; i++) {
      const b = i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
      unsignedSum += b;
      signedSum += b >= 128 ? b - 256 : b;
    }
    if (expectedChk !== unsignedSum && expectedChk !== signedSum) {
      throw new Error("corrupt tar header checksum");
    }

    const size = readTarNumber(header.subarray(124, 136));
    const mode = readTarNumber(header.subarray(100, 108));
    const flagByte = header[156] ?? 0;
    const typeflag = flagByte === 0 ? "0" : String.fromCharCode(flagByte);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    const nextOffset = dataStart + Math.ceil(size / 512) * 512;
    if (nextOffset > tarBytes.byteLength) {
      throw new Error("truncated tar archive");
    }
    const payload = tarBytes.subarray(dataStart, dataEnd);

    if (typeflag === "L") {
      nextLongName = readTarString(payload);
      offset = nextOffset;
      continue;
    }
    if (typeflag === "K") {
      nextLongLink = readTarString(payload);
      offset = nextOffset;
      continue;
    }
    if (typeflag === "x") {
      const pax = parsePaxRecords(payload);
      if (pax.path !== undefined) paxPath = pax.path;
      if (pax.linkpath !== undefined) paxLink = pax.linkpath;
      offset = nextOffset;
      continue;
    }
    if (typeflag === "g") {
      offset = nextOffset;
      continue;
    }

    const name = readTarString(header.subarray(0, 100));
    const magic = readTarString(header.subarray(257, 263));
    const prefix = magic === "ustar" || magic === "ustar " ? readTarString(header.subarray(345, 500)) : "";
    const rawPath = paxPath ?? nextLongName ?? (prefix ? `${prefix}/${name}` : name);
    const linkname = paxLink ?? nextLongLink ?? readTarString(header.subarray(157, 257));
    paxPath = undefined;
    paxLink = undefined;
    nextLongName = undefined;
    nextLongLink = undefined;

    const stripped = rawPath.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
    if (stripped !== "" && stripped !== ".") {
      const normalized = normalizeWorkspaceRelPath(stripped);
      if (typeflag === "2") {
        if (!linkname || linkname.startsWith("/")) {
          throw new Error(`tar symlink "${rawPath}" escapes workspace`);
        }
        const resolvedLink = posix.normalize(posix.join(posix.dirname(normalized), linkname));
        if (resolvedLink === ".." || resolvedLink.startsWith("../") || resolvedLink.startsWith("/")) {
          throw new Error(`tar symlink "${rawPath}" escapes workspace`);
        }
      }
      entries.push({ relPath: normalized, typeflag, mode, data: payload, linkname });
    }
    offset = nextOffset;
  }
  return entries;
}

function assertNoSymlinkAncestors(destDir: string, relPath: string): void {
  const parts = relPath.split("/");
  let current = destDir;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!part) continue;
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`workspace entry "${relPath}" traverses symlinked directory`);
    }
  }
}

function extractWorkspaceTar(destDir: string, tarZstBytes: Uint8Array): void {
  const entries = parseWorkspaceTar(zstdDecompressSync(tarZstBytes));
  for (const entry of entries) {
    const full = join(destDir, ...entry.relPath.split("/"));
    if (!full.startsWith(`${destDir}/`)) throw new Error("tar target escapes workspace");
    assertNoSymlinkAncestors(destDir, entry.relPath);
    if (entry.typeflag === "5") {
      mkdirSync(full, { recursive: true, mode: (entry.mode || 0o755) | 0o700 });
    } else if (entry.typeflag === "2") {
      mkdirSync(dirname(full), { recursive: true });
      rmSync(full, { recursive: true, force: true });
      symlinkSync(entry.linkname, full);
    } else if (entry.typeflag === "0") {
      mkdirSync(dirname(full), { recursive: true });
      rmSync(full, { recursive: true, force: true });
      writeFileSync(full, entry.data, { mode: entry.mode || 0o644 });
    }
  }
}

function parseCidManifestJson(raw: string): WorkspaceCidFileEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const obj = asObject(parsed);
  const files = asArray(obj?.files);
  if (!files) return [];
  const out: WorkspaceCidFileEntry[] = [];
  for (const item of files) {
    const rec = asObject(item);
    if (!rec) continue;
    const rawPath = typeof rec.path === "string" ? rec.path : "";
    const cid = typeof rec.cid === "string" ? rec.cid.trim() : "";
    const sha256 = typeof rec.sha256 === "string" ? rec.sha256.trim().toLowerCase() : "";
    const size = typeof rec.size === "number" && Number.isInteger(rec.size) && rec.size >= 0 ? rec.size : -1;
    const mode = typeof rec.mode === "number" && Number.isInteger(rec.mode) ? rec.mode : 0o644;
    if (!rawPath || !cid || !/^[0-9a-f]{64}$/.test(sha256) || size < 0) continue;
    try {
      const path = normalizeWorkspaceRelPath(rawPath);
      if (!isExternalizableWorkspacePath(path)) continue;
      if (rawCidFromSha256Hex(sha256).toString() !== cid) continue;
      out.push({ path, cid, sha256, size, mode });
    } catch {}
  }
  return out;
}

export function extractArchiveCidRefs(archiveBytes: Uint8Array): Set<string> {
  const cids = new Set<string>();
  try {
    const entries = parseWorkspaceTar(zstdDecompressSync(archiveBytes));
    const hit = entries.find((e) => e.relPath === CID_MANIFEST_REL_PATH && e.typeflag === "0");
    if (!hit) return cids;
    for (const item of parseCidManifestJson(Buffer.from(hit.data).toString("utf8"))) {
      cids.add(item.cid);
    }
  } catch {
    return cids;
  }
  return cids;
}

export function scopeBotWorkspaceArchive(archiveBytes: Uint8Array, botSubdir: string): Uint8Array {
  const cleanBotSubdir = sanitizeTransferSubdir(botSubdir);
  if (!cleanBotSubdir) return archiveBytes;
  const entries = parseWorkspaceTar(zstdDecompressSync(archiveBytes));
  const manifestEntry = entries.find((e) => e.relPath === CID_MANIFEST_REL_PATH && e.typeflag === "0");
  const cidItems = manifestEntry ? parseCidManifestJson(Buffer.from(manifestEntry.data).toString("utf8")) : [];
  const isTeamArchive =
    entries.some(
      (e) =>
        e.relPath !== CID_MANIFEST_REL_PATH &&
        (e.relPath === "bots" || e.relPath.startsWith("bots/") || e.relPath === "shared" || e.relPath.startsWith("shared/")),
    ) || cidItems.some((item) => item.path.startsWith("bots/") || item.path.startsWith("shared/"));
  if (!isTeamArchive) return archiveBytes;

  const prefix = `${cleanBotSubdir}/`;
  const chunks: Buffer[] = [];
  const emittedDirs = new Set<string>();
  const nowSec = Math.floor(Date.now() / 1000);
  const ensureParents = (relPath: string): void => {
    const parts = relPath.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join("/");
      if (!emittedDirs.has(parent)) {
        emittedDirs.add(parent);
        appendTarEntry(chunks, `./${parent}/`, 0o755, nowSec, "5");
      }
    }
  };
  for (const entry of entries) {
    if (entry.relPath === CID_MANIFEST_REL_PATH || !entry.relPath.startsWith(prefix)) continue;
    const subRel = entry.relPath.slice(prefix.length).replace(/\/+$/, "");
    if (!subRel) continue;
    ensureParents(subRel);
    if (entry.typeflag === "5") {
      if (!emittedDirs.has(subRel)) {
        emittedDirs.add(subRel);
        appendTarEntry(chunks, `./${subRel}/`, entry.mode || 0o755, nowSec, "5");
      }
    } else if (entry.typeflag === "2") {
      appendTarEntry(chunks, `./${subRel}`, entry.mode || 0o777, nowSec, "2", undefined, entry.linkname);
    } else if (entry.typeflag === "0") {
      appendTarEntry(chunks, `./${subRel}`, entry.mode || 0o644, nowSec, "0", Buffer.from(entry.data));
    }
  }
  const scopedCids = cidItems
    .filter((item) => item.path.startsWith(prefix))
    .map((item) => ({ ...item, path: item.path.slice(prefix.length) }))
    .filter((item) => item.path.length > 0);
  if (scopedCids.length > 0) {
    ensureParents(CID_MANIFEST_REL_PATH);
    appendTarEntry(
      chunks,
      `./${CID_MANIFEST_REL_PATH}`,
      0o600,
      nowSec,
      "0",
      Buffer.from(JSON.stringify({ v: 1, files: scopedCids }), "utf8"),
    );
  }
  chunks.push(Buffer.alloc(1024, 0));
  return new Uint8Array(zstdCompressSync(Buffer.concat(chunks)));
}

export async function executeWorkspacePull(
  workspaceDir: string,
  tmpParentDir: string,
  endpoint: SandboxTransferEndpoint,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  const baseUrl = endpoint.url.replace(/\/+$/, "");
  const headers = { authorization: `Bearer ${endpoint.token}` };
  const archiveRes = await fetchFn(`${baseUrl}/archive`, {
    method: "GET",
    headers,
    ...(signal ? { signal } : {}),
  });
  if (!archiveRes.ok) {
    throw new Error(`workspace archive pull failed (${archiveRes.status})`);
  }
  const archiveBytes = new Uint8Array(await archiveRes.arrayBuffer());
  const expectedSha = endpoint.expectedSha256 ?? archiveRes.headers.get("x-pol-sha256") ?? undefined;
  if (expectedSha && sha256HexOf(archiveBytes) !== expectedSha.toLowerCase()) {
    throw new Error("workspace archive SHA-256 mismatch");
  }

  mkdirSync(tmpParentDir, { recursive: true });
  const stageDir = mkdtempSync(join(tmpParentDir, "pol-restore-"));
  try {
    extractWorkspaceTar(stageDir, archiveBytes);
    const manifestFile = join(stageDir, ...CID_MANIFEST_REL_PATH.split("/"));
    if (existsSync(manifestFile)) {
      const entries = parseCidManifestJson(readFileSync(manifestFile, "utf8"));
      rmSync(manifestFile, { force: true });
      for (const item of entries) {
        const blobRes = await fetchFn(`${baseUrl}/blob/${encodeURIComponent(item.cid)}`, {
          method: "GET",
          headers,
          ...(signal ? { signal } : {}),
        });
        if (blobRes.status === 404) continue;
        if (!blobRes.ok) {
          throw new Error(`workspace blob pull failed (${blobRes.status})`);
        }
        const blobBytes = new Uint8Array(await blobRes.arrayBuffer());
        if (blobBytes.byteLength !== item.size || sha256HexOf(blobBytes) !== item.sha256) {
          throw new Error(`workspace blob integrity check failed for ${item.path}`);
        }
        const dest = join(stageDir, ...item.path.split("/"));
        if (!dest.startsWith(`${stageDir}/`)) throw new Error("blob destination escapes workspace");
        assertNoSymlinkAncestors(stageDir, item.path);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, blobBytes, { mode: item.mode & 0o777 });
        chmodSync(dest, item.mode & 0o777);
      }
    }

    const cleanSubdir = sanitizeTransferSubdir(endpoint.targetSubdir);
    if (cleanSubdir) {
      assertNoSymlinkAncestors(workspaceDir, `${cleanSubdir}/_`);
    }
    const targetWorkspaceDir = cleanSubdir ? join(workspaceDir, ...cleanSubdir.split("/")) : workspaceDir;
    mkdirSync(targetWorkspaceDir, { recursive: true });
    for (const old of readdirSync(targetWorkspaceDir)) {
      rmSync(join(targetWorkspaceDir, old), { recursive: true, force: true });
    }
    for (const next of readdirSync(stageDir)) {
      renameSync(join(stageDir, next), join(targetWorkspaceDir, next));
    }
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

export async function executeWorkspacePush(
  workspaceDir: string,
  endpoint: SandboxTransferEndpoint,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  if (!existsSync(workspaceDir) || readdirSync(workspaceDir).length === 0) {
    throw new Error("workspace is empty");
  }
  const baseUrl = endpoint.url.replace(/\/+$/, "");
  const authHeaders = { authorization: `Bearer ${endpoint.token}` };

  interface CandidateLargeFile {
    readonly path: string;
    readonly fullPath: string;
    readonly sha256: string;
    readonly size: number;
    readonly mode: number;
  }

  const candidates: CandidateLargeFile[] = [];
  const scan = (absDir: string, relPrefix: string): void => {
    const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(absDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const stat = lstatSync(full);
      if (stat.isDirectory()) {
        scan(full, rel);
      } else if (stat.isFile() && stat.size >= WORKSPACE_CID_MIN_BYTES && isExternalizableWorkspacePath(rel)) {
        const buf = readFileSync(full);
        candidates.push({
          path: rel,
          fullPath: full,
          sha256: sha256HexOf(buf),
          size: buf.byteLength,
          mode: stat.mode & 0o777,
        });
      }
    }
  };
  scan(workspaceDir, "");

  const cidEntries: WorkspaceCidFileEntry[] = [];
  const excluded = new Set<string>();

  if (candidates.length > 0) {
    const checkRes = await fetchFn(`${baseUrl}/check`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        files: candidates.map((c) => ({ path: c.path, sha256: c.sha256, size: c.size, mode: c.mode })),
      }),
      ...(signal ? { signal } : {}),
    });
    if (!checkRes.ok) {
      throw new Error(`workspace cid check failed (${checkRes.status})`);
    }
    const checkBody = asObject(await checkRes.json());
    const results = asArray(checkBody?.files) ?? [];
    const byPath = new Map<string, { readonly cid: string; readonly needUpload: boolean }>();
    for (const item of results) {
      const rec = asObject(item);
      if (rec && typeof rec.path === "string" && typeof rec.cid === "string") {
        byPath.set(rec.path, { cid: rec.cid, needUpload: rec.needUpload !== false });
      }
    }

    const uploadedShas = new Set<string>();
    for (const cand of candidates) {
      const decision = byPath.get(cand.path);
      if (!decision) continue;
      if (decision.needUpload && !uploadedShas.has(cand.sha256)) {
        const bytes = readFileSync(cand.fullPath);
        const upRes = await fetchFn(`${baseUrl}/blob`, {
          method: "POST",
          headers: {
            ...authHeaders,
            "content-type": "application/octet-stream",
            "x-pol-sha256": cand.sha256,
          },
          body: bytes,
          ...(signal ? { signal } : {}),
        });
        if (!upRes.ok) {
          throw new Error(`workspace blob upload failed (${upRes.status})`);
        }
        uploadedShas.add(cand.sha256);
      }
      excluded.add(cand.path);
      cidEntries.push({
        path: cand.path,
        cid: decision.cid,
        sha256: cand.sha256,
        size: cand.size,
        mode: cand.mode,
      });
    }
  }

  const injected =
    cidEntries.length > 0
      ? [
          {
            relPath: CID_MANIFEST_REL_PATH,
            bytes: new Uint8Array(Buffer.from(JSON.stringify({ v: 1, files: cidEntries }), "utf8")),
            mode: 0o600,
          },
        ]
      : [];
  const tarZst = new Uint8Array(zstdCompressSync(packFilteredWorkspaceTar(workspaceDir, excluded, injected)));
  const archiveSha = sha256HexOf(tarZst);
  const pushRes = await fetchFn(`${baseUrl}/archive`, {
    method: "POST",
    headers: {
      ...authHeaders,
      "content-type": "application/octet-stream",
      "x-pol-sha256": archiveSha,
    },
    body: tarZst,
    ...(signal ? { signal } : {}),
  });
  if (!pushRes.ok) {
    throw new Error(`workspace archive upload failed (${pushRes.status})`);
  }
}

const VM_TRANSFER_SCRIPT = `
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

const cfg = JSON.parse(process.env.POL_XFER_JSON || "{}");
const baseUrl = String(cfg.url || "").replace(/\\/+$/, "");
const authHeaders = { authorization: "Bearer " + String(cfg.token || "") };
const wsDir = process.env.POL_XFER_WS || "/workspace";
const tmpRoot = process.env.POL_XFER_TMP || "/tmp";
const CID_MANIFEST = ".pol/cid-files.json";
const MIN_BYTES = 65536;

const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");

function normRel(raw) {
  const t = String(raw).trim().replace(/^(?:\\.\\/)+/, "").replace(/\\/+$/, "");
  if (!t || t === "." || t.includes("\\0")) throw new Error("invalid path");
  const n = posix.normalize(t);
  if (n === "." || n === ".." || n.startsWith("/") || n.startsWith("../") || n.includes("/../")) throw new Error("escaped path");
  return n;
}

function isExt(rel) {
  return rel !== ".pi" && !rel.startsWith(".pi/") && rel !== ".pol" && !rel.startsWith(".pol/");
}

function noSymAnc(root, rel) {
  const parts = rel.split("/");
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!parts[i]) continue;
    cur = join(cur, parts[i]);
    if (lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("symlink ancestor");
  }
}

function readStr(b) {
  const z = b.indexOf(0);
  return Buffer.from(z >= 0 ? b.subarray(0, z) : b).toString("utf8");
}

function readNum(f) {
  const first = f[0] ?? 0;
  if ((first & 0x80) !== 0) {
    let v = 0;
    for (let i = 1; i < f.length; i++) v = v * 256 + (f[i] ?? 0);
    return v;
  }
  const r = readStr(f).trim();
  if (!r) return 0;
  if (!/^[0-7]+$/.test(r)) throw new Error("bad tar octal");
  return Number.parseInt(r, 8);
}

function parsePax(b) {
  const out = {};
  let p = 0;
  while (p < b.byteLength && b[p] !== 0) {
    const sp = b.indexOf(0x20, p);
    if (sp < 0) break;
    const len = Number.parseInt(Buffer.from(b.subarray(p, sp)).toString("ascii"), 10);
    if (!Number.isFinite(len) || len <= sp - p || p + len > b.byteLength) break;
    const end = b[p + len - 1] === 0x0a ? p + len - 1 : p + len;
    const rec = Buffer.from(b.subarray(sp + 1, end)).toString("utf8");
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    p += len;
  }
  return out;
}

function extractTar(destDir, tarBytes) {
  if (tarBytes.byteLength < 512 || tarBytes.byteLength % 512 !== 0) throw new Error("bad tar size");
  let off = 0, longN, longL, paxN, paxL;
  while (off + 512 <= tarBytes.byteLength) {
    const h = tarBytes.subarray(off, off + 512);
    let zero = true;
    for (let i = 0; i < 512; i++) if (h[i] !== 0) { zero = false; break; }
    if (zero) break;
    const chk = readNum(h.subarray(148, 156));
    let us = 0, ss = 0;
    for (let i = 0; i < 512; i++) {
      const b = i >= 148 && i < 156 ? 0x20 : (h[i] ?? 0);
      us += b;
      ss += b >= 128 ? b - 256 : b;
    }
    if (chk !== us && chk !== ss) throw new Error("bad tar checksum");
    const sz = readNum(h.subarray(124, 136));
    const mode = readNum(h.subarray(100, 108));
    const fb = h[156] ?? 0;
    const tf = fb === 0 ? "0" : String.fromCharCode(fb);
    const ds = off + 512, de = ds + sz, nxt = ds + Math.ceil(sz / 512) * 512;
    if (nxt > tarBytes.byteLength) throw new Error("truncated tar");
    const data = tarBytes.subarray(ds, de);
    if (tf === "L") { longN = readStr(data); off = nxt; continue; }
    if (tf === "K") { longL = readStr(data); off = nxt; continue; }
    if (tf === "x") { const px = parsePax(data); if (px.path !== undefined) paxN = px.path; if (px.linkpath !== undefined) paxL = px.linkpath; off = nxt; continue; }
    if (tf === "g") { off = nxt; continue; }
    const nm = readStr(h.subarray(0, 100));
    const mg = readStr(h.subarray(257, 263));
    const pf = mg === "ustar" || mg === "ustar " ? readStr(h.subarray(345, 500)) : "";
    const rawP = paxN ?? longN ?? (pf ? pf + "/" + nm : nm);
    const link = paxL ?? longL ?? readStr(h.subarray(157, 257));
    paxN = paxL = longN = longL = undefined;
    const st = rawP.replace(/^(?:\\.\\/)+/, "").replace(/\\/+$/, "");
    if (st && st !== ".") {
      const rel = normRel(st);
      if (tf === "2") {
        if (!link || link.startsWith("/")) throw new Error("escaped symlink");
        const rl = posix.normalize(posix.join(posix.dirname(rel), link));
        if (rl === ".." || rl.startsWith("../") || rl.startsWith("/")) throw new Error("escaped symlink");
      }
      const full = join(destDir, ...rel.split("/"));
      if (!full.startsWith(destDir + "/")) throw new Error("escaped target");
      noSymAnc(destDir, rel);
      if (tf === "5") mkdirSync(full, { recursive: true, mode: (mode || 0o755) | 0o700 });
      else if (tf === "2") { mkdirSync(dirname(full), { recursive: true }); rmSync(full, { recursive: true, force: true }); symlinkSync(link, full); }
      else if (tf === "0") { mkdirSync(dirname(full), { recursive: true }); rmSync(full, { recursive: true, force: true }); writeFileSync(full, data, { mode: mode || 0o644 }); }
    }
    off = nxt;
  }
}

function writeOct(h, off, w, val) {
  const d = Math.max(0, Math.floor(val)).toString(8).padStart(w - 1, "0");
  h.write(d.slice(-(w - 1)), off, w - 1, "ascii");
  h[off + w - 1] = 0;
}

function hdr(name, mode, size, mtime, flag, link = "") {
  const h = Buffer.alloc(512, 0);
  h.write(name, 0, 100, "utf8");
  writeOct(h, 100, 8, mode & 0o7777);
  writeOct(h, 108, 8, 0);
  writeOct(h, 116, 8, 0);
  writeOct(h, 124, 12, size);
  writeOct(h, 136, 12, mtime);
  h.fill(0x20, 148, 156);
  h[156] = flag.charCodeAt(0);
  if (link) h.write(link, 157, 100, "utf8");
  h.write("ustar\\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  let s = 0;
  for (let i = 0; i < 512; i++) s += h[i];
  h.write(s.toString(8).padStart(6, "0"), 148, 6, "ascii");
  h[154] = 0;
  h[155] = 0x20;
  return h;
}

function addEntry(chunks, p, mode, mtime, flag, data, link = "") {
  if (Buffer.byteLength(link, "utf8") > 99) {
    const ll = Buffer.from(link + "\\0", "utf8");
    chunks.push(hdr("././@LongLink", 0o644, ll.length, 0, "K"), ll);
    const pad = (512 - (ll.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  if (Buffer.byteLength(p, "utf8") > 99) {
    const ln = Buffer.from(p + "\\0", "utf8");
    chunks.push(hdr("././@LongLink", 0o644, ln.length, 0, "L"), ln);
    const pad = (512 - (ln.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  const sz = data ? data.length : 0;
  chunks.push(hdr(p, mode, sz, mtime, flag, link));
  if (data && sz > 0) {
    chunks.push(data);
    const pad = (512 - (sz % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
}

if (cfg.mode === "pull") {
  const res = await fetch(baseUrl + "/archive", { method: "GET", headers: authHeaders });
  if (!res.ok) throw new Error("archive pull HTTP " + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const exp = cfg.expectedSha256 || res.headers.get("x-pol-sha256");
  if (exp && sha256Hex(bytes) !== String(exp).toLowerCase()) throw new Error("archive sha256 mismatch");
  const stageDir = mkdtempSync(join(tmpRoot, "pol-restore-"));
  try {
    extractTar(stageDir, zstdDecompressSync(bytes));
    const mf = join(stageDir, ".pol", "cid-files.json");
    if (existsSync(mf)) {
      const parsed = JSON.parse(readFileSync(mf, "utf8"));
      rmSync(mf, { force: true });
      for (const item of Array.isArray(parsed?.files) ? parsed.files : []) {
        const rel = normRel(item.path);
        if (!isExt(rel)) continue;
        const bRes = await fetch(baseUrl + "/blob/" + encodeURIComponent(item.cid), { method: "GET", headers: authHeaders });
        if (bRes.status === 404) continue;
        if (!bRes.ok) throw new Error("blob pull HTTP " + bRes.status);
        const bBytes = new Uint8Array(await bRes.arrayBuffer());
        if (bBytes.byteLength !== item.size || sha256Hex(bBytes) !== String(item.sha256).toLowerCase()) throw new Error("blob integrity failed");
        const dest = join(stageDir, ...rel.split("/"));
        noSymAnc(stageDir, rel);
        mkdirSync(dirname(dest), { recursive: true });
        const m = typeof item.mode === "number" ? (item.mode & 0o777) : 0o644;
        writeFileSync(dest, bBytes, { mode: m });
        chmodSync(dest, m);
      }
    }
    mkdirSync(wsDir, { recursive: true });
    for (const old of readdirSync(wsDir)) rmSync(join(wsDir, old), { recursive: true, force: true });
    for (const nxt of readdirSync(stageDir)) renameSync(join(stageDir, nxt), join(wsDir, nxt));
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
} else if (cfg.mode === "push") {
  if (!existsSync(wsDir) || readdirSync(wsDir).length === 0) throw new Error("empty workspace");
  const exclDirs = new Set(["__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".cache", "node_modules", ".venv", ".next", ".turbo", ".npm", ".pnpm-store"]);
  const skipArc = (rel, isDir) => rel === ".pol/plugins.json" || rel.endsWith("/.pol/plugins.json") || (isDir && exclDirs.has(posix.basename(rel)));
  const cands = [];
  const scan = (dir, pre) => {
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, ent.name);
      const rel = pre ? pre + "/" + ent.name : ent.name;
      const st = lstatSync(full);
      if (skipArc(rel, st.isDirectory())) continue;
      if (st.isDirectory()) scan(full, rel);
      else if (st.isFile() && st.size >= MIN_BYTES && isExt(rel)) {
        const buf = readFileSync(full);
        cands.push({ path: rel, fullPath: full, sha256: sha256Hex(buf), size: buf.byteLength, mode: st.mode & 0o777 });
      }
    }
  };
  scan(wsDir, "");
  const excl = new Set();
  const cidEntries = [];
  if (cands.length > 0) {
    const cRes = await fetch(baseUrl + "/check", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ files: cands.map((c) => ({ path: c.path, sha256: c.sha256, size: c.size, mode: c.mode })) }),
    });
    if (!cRes.ok) throw new Error("cid check HTTP " + cRes.status);
    const body = await cRes.json();
    const map = new Map((body?.files || []).map((f) => [f.path, f]));
    const sent = new Set();
    for (const c of cands) {
      const d = map.get(c.path);
      if (!d) continue;
      if (d.needUpload !== false && !sent.has(c.sha256)) {
        const uRes = await fetch(baseUrl + "/blob", {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/octet-stream", "x-pol-sha256": c.sha256 },
          body: readFileSync(c.fullPath),
        });
        if (!uRes.ok) throw new Error("blob upload HTTP " + uRes.status);
        sent.add(c.sha256);
      }
      excl.add(c.path);
      cidEntries.push({ path: c.path, cid: d.cid, sha256: c.sha256, size: c.size, mode: c.mode });
    }
  }
  const chunks = [];
  const dirs = new Set();
  const nowSec = Math.floor(Date.now() / 1000);
  const walk = (dir, pre) => {
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, ent.name);
      const rel = pre ? pre + "/" + ent.name : ent.name;
      if (excl.has(rel) || rel === CID_MANIFEST) continue;
      const st = lstatSync(full);
      if (skipArc(rel, st.isDirectory())) continue;
      const mt = Math.floor(st.mtimeMs / 1000);
      if (st.isDirectory()) {
        dirs.add(rel);
        addEntry(chunks, "./" + rel + "/", st.mode || 0o755, mt, "5");
        walk(full, rel);
      } else if (st.isSymbolicLink()) {
        addEntry(chunks, "./" + rel, 0o777, mt, "2", undefined, readlinkSync(full));
      } else if (st.isFile()) {
        addEntry(chunks, "./" + rel, st.mode || 0o644, mt, "0", readFileSync(full));
      }
    }
  };
  walk(wsDir, "");
  if (cidEntries.length > 0) {
    if (!dirs.has(".pol")) addEntry(chunks, "./.pol/", 0o755, nowSec, "5");
    addEntry(chunks, "./" + CID_MANIFEST, 0o600, nowSec, "0", Buffer.from(JSON.stringify({ v: 1, files: cidEntries }), "utf8"));
  }
  chunks.push(Buffer.alloc(1024, 0));
  const tarZst = zstdCompressSync(Buffer.concat(chunks));
  const pRes = await fetch(baseUrl + "/archive", {
    method: "POST",
    headers: { ...authHeaders, "content-type": "application/octet-stream", "x-pol-sha256": sha256Hex(tarZst) },
    body: tarZst,
  });
  if (!pRes.ok) throw new Error("archive upload HTTP " + pRes.status);
} else {
  throw new Error("unknown transfer mode");
}
`.trim();

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function buildVmTransferCommand(endpoint: SandboxTransferEndpoint): string {
  const cleanSubdir = sanitizeTransferSubdir(endpoint.targetSubdir);
  const wsEnv = cleanSubdir ? `POL_XFER_WS=/workspace/${cleanSubdir}` : "POL_XFER_WS=/workspace";
  const json = JSON.stringify(endpoint);
  const scriptB64 = Buffer.from(VM_TRANSFER_SCRIPT, "utf8").toString("base64");
  return `${wsEnv} POL_XFER_TMP=/tmp POL_XFER_JSON=${shellSingleQuote(json)} node --input-type=module -e "$(printf %s ${shellSingleQuote(scriptB64)} | base64 -d)"`;
}

export function parseVmTransferCommand(raw: string): SandboxTransferEndpoint | undefined {
  let trimmed = raw.trim();
  const ensureIdx = trimmed.indexOf("POL_XFER_WS=/workspace");
  if (ensureIdx > 0 && trimmed.slice(0, ensureIdx).trimEnd().endsWith("&&")) {
    trimmed = trimmed.slice(ensureIdx);
  }
  const prefixMatch = /^POL_XFER_WS=\/workspace(?:\/([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*))? POL_XFER_TMP=\/tmp POL_XFER_JSON='/.exec(
    trimmed,
  );
  if (!prefixMatch) return undefined;
  let envSubdir: string | undefined;
  if (prefixMatch[1]) {
    try {
      envSubdir = sanitizeTransferSubdir(prefixMatch[1]);
    } catch {
      return undefined;
    }
  }
  let pos = prefixMatch[0].length;
  let out = "";
  while (pos < trimmed.length) {
    const ch = trimmed[pos];
    if (ch === "'") {
      if (trimmed.slice(pos, pos + 5) === `'"'"'`) {
        out += "'";
        pos += 5;
        continue;
      }
      pos += 1;
      break;
    }
    out += ch;
    pos += 1;
  }
  if (!trimmed.slice(pos).startsWith(" node --input-type=module -e ")) return undefined;
  try {
    const parsed = asObject(JSON.parse(out));
    if (!parsed) return undefined;
    const mode = parsed.mode === "pull" || parsed.mode === "push" ? parsed.mode : undefined;
    const url = typeof parsed.url === "string" ? parsed.url : undefined;
    const token = typeof parsed.token === "string" ? parsed.token : undefined;
    const expectedSha256 = typeof parsed.expectedSha256 === "string" ? parsed.expectedSha256 : undefined;
    const jsonSubdir = typeof parsed.targetSubdir === "string" ? sanitizeTransferSubdir(parsed.targetSubdir) : undefined;
    const targetSubdir = envSubdir ?? jsonSubdir;
    if (!mode || !url || !token) return undefined;
    return {
      mode,
      url,
      token,
      ...(expectedSha256 ? { expectedSha256 } : {}),
      ...(targetSubdir ? { targetSubdir } : {}),
    };
  } catch {
    return undefined;
  }
}

export const AGENT_GATE_MOUNT_PATH = "pol-agent-gate/";
export const AGENT_GATE_METHODS = ["GET", "POST"] as const;

const MAX_TRANSFER_JSON_BYTES = 4 * 1024 * 1024;

interface TransferTicketEntry {
  readonly tokenDigest: Buffer;
  readonly tokenLength: number;
  readonly mode: "pull" | "push";
  readonly jobId: string;
  readonly asker: string;
  readonly owner: string;
  readonly allowedPullCids: ReadonlySet<string>;
  archive?: Uint8Array;
  readonly expectedSha256?: string;
}

class TransferHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function transferJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function transferErrorResponse(status: number, message: string, type = "invalid_request_error"): Response {
  return transferJsonResponse(status, {
    error: {
      message,
      type,
    },
  });
}

function extractTransferBearer(header: string | null): string | undefined {
  if (!header) return undefined;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return m?.[1];
}

function normalizeTransferPath(reqUrl: string, rest?: string): string {
  if (rest !== undefined) {
    return rest.replace(/^\/+|\/+$/g, "");
  }
  const pathname = new URL(reqUrl).pathname;
  const wellKnownPrefix = "/.well-known/pol-agent-gate/";
  if (pathname.startsWith(wellKnownPrefix)) {
    return pathname.slice(wellKnownPrefix.length).replace(/^\/+|\/+$/g, "");
  }
  const shortPrefix = "/pol-agent-gate/";
  if (pathname.startsWith(shortPrefix)) {
    return pathname.slice(shortPrefix.length).replace(/^\/+|\/+$/g, "");
  }
  return pathname.replace(/^\/+|\/+$/g, "");
}

async function readTransferJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > MAX_TRANSFER_JSON_BYTES) {
    throw new TransferHttpError(413, "request payload exceeds transfer limit");
  }
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TransferHttpError(400, "request body must be valid JSON");
  }
  const obj = asObject(parsed);
  if (!obj) throw new TransferHttpError(400, "request body must be a JSON object");
  return obj;
}

async function readTransferBinary(req: Request, maxBytes: number): Promise<Uint8Array> {
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new TransferHttpError(413, "binary payload exceeds workspace transfer limit");
  }
  return buf;
}

export interface WorkspaceTransferServerOptions {
  readonly storage?: Storage;
  readonly keepBlob?: (bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef;
}

export class WorkspaceTransferServer {
  private readonly opts: WorkspaceTransferServerOptions;
  private readonly transfers = new Map<string, TransferTicketEntry>();
  private readonly ownerExternalizedCids = new Map<string, Set<string>>();

  constructor(opts: WorkspaceTransferServerOptions = {}) {
    this.opts = opts;
  }

  private rememberOwnerCid(owner: string, cid: string): void {
    let set = this.ownerExternalizedCids.get(owner);
    if (!set) {
      set = new Set();
      this.ownerExternalizedCids.set(owner, set);
    }
    set.add(cid);
  }

  issueWorkspacePull(opts: {
    readonly jobId: string;
    readonly asker: string;
    readonly owner: string;
    readonly archive: Uint8Array;
    readonly gateUrl: string;
  }): SandboxTransferEndpoint {
    const token = `pgx_${randomBytes(32).toString("base64url")}`;
    const expectedSha256 = sha256HexOf(opts.archive);
    const allowedPullCids = extractArchiveCidRefs(opts.archive);
    for (const cid of allowedPullCids) this.rememberOwnerCid(opts.owner, cid);
    this.transfers.set(randomUUID(), {
      tokenDigest: createHash("sha256").update(token).digest(),
      tokenLength: token.length,
      mode: "pull",
      jobId: opts.jobId,
      asker: opts.asker,
      owner: opts.owner,
      allowedPullCids,
      archive: opts.archive,
      expectedSha256,
    });
    return {
      mode: "pull",
      url: `${opts.gateUrl.replace(/\/+$/, "")}/transfer`,
      token,
      expectedSha256,
    };
  }

  issueWorkspacePush(opts: {
    readonly jobId: string;
    readonly asker: string;
    readonly owner: string;
    readonly gateUrl: string;
  }): SandboxTransferEndpoint & { takeArchive(): Uint8Array | undefined } {
    const token = `pgx_${randomBytes(32).toString("base64url")}`;
    const entry: TransferTicketEntry = {
      tokenDigest: createHash("sha256").update(token).digest(),
      tokenLength: token.length,
      mode: "push",
      jobId: opts.jobId,
      asker: opts.asker,
      owner: opts.owner,
      allowedPullCids: new Set(),
    };
    this.transfers.set(randomUUID(), entry);
    return {
      mode: "push",
      url: `${opts.gateUrl.replace(/\/+$/, "")}/transfer`,
      token,
      takeArchive: () => entry.archive,
    };
  }

  revokeToken(token: string): void {
    const digest = createHash("sha256").update(token).digest();
    for (const [entryId, entry] of this.transfers) {
      if (timingSafeEqual(digest, entry.tokenDigest) && token.length === entry.tokenLength) {
        this.transfers.delete(entryId);
      }
    }
  }

  revokeJob(jobId: string): void {
    for (const [entryId, entry] of this.transfers) {
      if (entry.jobId === jobId) {
        this.transfers.delete(entryId);
      }
    }
  }

  route(): {
    readonly path: string;
    readonly methods: readonly string[];
    handle(req: Request, rest: string): Promise<Response>;
  } {
    return {
      path: AGENT_GATE_MOUNT_PATH,
      methods: AGENT_GATE_METHODS,
      handle: (req, rest) => this.handle(req, rest),
    };
  }

  private authenticate(req: Request): TransferTicketEntry | undefined {
    const candidate = extractTransferBearer(req.headers.get("authorization"));
    if (!candidate?.startsWith("pgx_")) return undefined;
    const candidateDigest = createHash("sha256").update(candidate).digest();
    let matched: TransferTicketEntry | undefined;
    for (const entry of this.transfers.values()) {
      const digestEqual = timingSafeEqual(candidateDigest, entry.tokenDigest);
      if (digestEqual && candidate.length === entry.tokenLength) {
        matched = entry;
      }
    }
    return matched;
  }

  private async handleTransfer(req: Request, subpath: string, entry: TransferTicketEntry): Promise<Response> {
    if (entry.mode === "pull") {
      if (req.method === "GET" && subpath === "transfer/archive") {
        if (!entry.archive) return transferErrorResponse(404, "workspace archive is unavailable", "not_found_error");
        return new Response(Buffer.from(entry.archive), {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(entry.archive.byteLength),
            "cache-control": "no-store",
            ...(entry.expectedSha256 ? { "x-pol-sha256": entry.expectedSha256 } : {}),
          },
        });
      }
      if (req.method === "GET" && subpath.startsWith("transfer/blob/")) {
        const rawCid = decodeURIComponent(subpath.slice("transfer/blob/".length)).trim();
        if (!entry.allowedPullCids.has(rawCid)) {
          return transferErrorResponse(403, "blob is not referenced by this checkpoint", "permission_error");
        }
        let cid: Cid;
        try {
          cid = Cid.parse(rawCid);
        } catch {
          return transferErrorResponse(400, "invalid blob cid");
        }
        const access = inspectHostBlobAccess(this.opts.storage, entry.asker, entry.owner, cid);
        if (access.deniedByForeignRecord) {
          return transferErrorResponse(403, "blob belongs to another user's private record", "permission_error");
        }
        const bytes = readHostBlobBytes(this.opts.storage, cid);
        if (!bytes) {
          return transferErrorResponse(404, "blob not found", "not_found_error");
        }
        return new Response(Buffer.from(bytes), {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(bytes.byteLength),
            "cache-control": "no-store",
          },
        });
      }
      return transferErrorResponse(404, `unknown pull endpoint: ${subpath}`, "not_found_error");
    }

    if (req.method === "POST" && subpath === "transfer/check") {
      const body = await readTransferJson(req);
      const rawFiles = asArray(body.files) ?? [];
      const out: Array<{
        readonly path: string;
        readonly cid: string;
        readonly needUpload: boolean;
      }> = [];
      for (const item of rawFiles) {
        const rec = asObject(item);
        if (!rec || typeof rec.path !== "string" || typeof rec.sha256 !== "string") continue;
        const cleanPath = normalizeWorkspaceRelPath(rec.path);
        const cid = rawCidFromSha256Hex(rec.sha256);
        const cidStr = cid.toString();
        const access = inspectHostBlobAccess(this.opts.storage, entry.asker, entry.owner, cid);
        const knownForOwner = this.ownerExternalizedCids.get(entry.owner)?.has(cidStr) === true;
        const alreadyHeld = access.exists && !access.deniedByForeignRecord && (access.authorizedByRecord || knownForOwner);
        if (alreadyHeld) this.rememberOwnerCid(entry.owner, cidStr);
        out.push({ path: cleanPath, cid: cidStr, needUpload: !alreadyHeld });
      }
      return transferJsonResponse(200, { ok: true, files: out });
    }

    if (req.method === "POST" && subpath === "transfer/blob") {
      const bytes = await readTransferBinary(req, MAX_WORKSPACE_TRANSFER_BYTES);
      const expectedSha = req.headers.get("x-pol-sha256")?.trim().toLowerCase();
      const actualSha = sha256HexOf(bytes);
      if (!expectedSha || actualSha !== expectedSha) {
        return transferErrorResponse(400, "uploaded blob SHA-256 mismatch");
      }
      const kept = this.opts.keepBlob
        ? await this.opts.keepBlob(bytes, "application/octet-stream")
        : this.opts.storage
          ? writeFallbackHostBlob(this.opts.storage, bytes)
          : { cid: rawCidFromSha256Hex(actualSha).toString(), size: bytes.byteLength };
      this.rememberOwnerCid(entry.owner, kept.cid);
      return transferJsonResponse(200, { ok: true, cid: kept.cid, size: kept.size });
    }

    if (req.method === "POST" && subpath === "transfer/archive") {
      const bytes = await readTransferBinary(req, MAX_WORKSPACE_TRANSFER_BYTES);
      const expectedSha = req.headers.get("x-pol-sha256")?.trim().toLowerCase();
      const actualSha = sha256HexOf(bytes);
      if (!expectedSha || actualSha !== expectedSha) {
        return transferErrorResponse(400, "uploaded archive SHA-256 mismatch");
      }
      entry.archive = bytes;
      return transferJsonResponse(200, { ok: true, bytes: bytes.byteLength });
    }

    return transferErrorResponse(404, `unknown push endpoint: ${subpath}`, "not_found_error");
  }

  async handle(req: Request, rest?: string): Promise<Response> {
    const subpath = normalizeTransferPath(req.url, rest);
    if (subpath === "transfer" || subpath.startsWith("transfer/")) {
      const transfer = this.authenticate(req);
      if (!transfer) {
        return transferErrorResponse(401, "invalid or expired workspace transfer token", "authentication_error");
      }
      try {
        return await this.handleTransfer(req, subpath, transfer);
      } catch (err) {
        if (err instanceof TransferHttpError) return transferErrorResponse(err.status, err.message);
        return transferErrorResponse(400, err instanceof Error ? err.message : "workspace transfer failed");
      }
    }
    return transferErrorResponse(404, "not found", "not_found_error");
  }
}
