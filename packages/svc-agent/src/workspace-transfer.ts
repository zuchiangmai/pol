import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import * as zlib from "node:zlib";
import type { Storage } from "@pol/host";
import { asArray, asObject } from "@pol/svc-kit";
import { Cid, RAW } from "@pol/zu";
import { CACHE_DIRECTORY_SIGNATURE, MAX_CACHE_DIRECTORY_TAG_BYTES, shellQuote, shouldSkipPortableWorkspaceFile } from "rakazo-computer";
import { blobAccess, blobSize, putStorageAgentBlob, readStoredBlob } from "./record-scope.ts";
import type { KeptBlobRef } from "./tools.ts";

const { dirname, join, posix } = path;
export const WORKSPACE_CID_MIN_BYTES = 65_536;
export const MAX_WORKSPACE_TRANSFER_BYTES = 200 * 1024 * 1024;
export const LARGE_INPUT_CHECKPOINT_SKIP_BYTES = 16 * 1024 * 1024;
export const MAX_WORKSPACE_ARCHIVE_ENTRIES = 16_384;
const CID_MANIFEST_REL_PATH = ".pol/cid-files.json";
const EXTRA_EXCLUDED_SEGMENTS = [".pytest_cache", ".mypy_cache", ".ruff_cache"] as const;
const EXTRA_EXCLUDED_SEGMENT_SET: ReadonlySet<string> = new Set(EXTRA_EXCLUDED_SEGMENTS);
const TRANSFER_STAGING_SEGMENT = /^\.pol-(?:stage|parts|ckpt)-/;

export function transferTimeout(bytes: number, timeoutMs: number): number {
  return Math.min(600_000, timeoutMs + Math.ceil(bytes / 131_072) * 1000);
}

export function isExcludedWorkspaceArchivePath(rel: string, isDir: boolean): boolean {
  const clean = rel.replace(/^(?:\.\/)+/, "");
  if (clean === "MEMORY.md" || clean === "shared/MEMORY.md" || /^bots\/[^/]+\/MEMORY\.md$/.test(clean)) return true;
  if (clean === ".pol/MEMORY.md" || clean.endsWith("/.pol/MEMORY.md")) return true;
  if (clean === ".pol/SHARED_MEMORY.md" || clean.endsWith("/.pol/SHARED_MEMORY.md")) return true;
  if (clean === ".pol/plugins.json" || clean.endsWith("/.pol/plugins.json")) return true;
  if (clean === CID_MANIFEST_REL_PATH || clean.endsWith(`/${CID_MANIFEST_REL_PATH}`)) return true;
  if (clean.split("/").some((seg) => EXTRA_EXCLUDED_SEGMENT_SET.has(seg) || TRANSFER_STAGING_SEGMENT.test(seg))) return true;
  return shouldSkipPortableWorkspaceFile(clean, isDir);
}

export function isTaggedCacheDirectory(dir: string): boolean {
  const tag = join(dir, "CACHEDIR.TAG");
  const st = fs.lstatSync(tag, { throwIfNoEntry: false });
  if (!st?.isFile() || st.size >= MAX_CACHE_DIRECTORY_TAG_BYTES) return false;
  try {
    return fs.readFileSync(tag).subarray(0, CACHE_DIRECTORY_SIGNATURE.length).toString("utf8") === CACHE_DIRECTORY_SIGNATURE;
  } catch {
    return false;
  }
}

const TAR_ENV = { ...process.env, COPYFILE_DISABLE: "1" };

function loadPortableSkipPolicyJs(): string {
  const src = fs.readFileSync(new URL("./workspace-save-policy.ts", import.meta.resolve("rakazo-computer")), "utf8");
  return src
    .replace(/^export /gm, "")
    .replace(": readonly string[]", "")
    .replace(" as const;", ";")
    .replace("(relative: string, isDirectory = false): boolean", "(relative, isDirectory = false)");
}

const PORTABLE_SKIP_POLICY_JS = loadPortableSkipPolicyJs();

export interface WorkspaceCidFileEntry {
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
  readonly merge?: boolean;
}

export type WorkspaceTransfer =
  | SandboxTransferEndpoint
  | {
      readonly mode: "disk";
      readonly file: string;
      readonly expectedSha256: string;
      readonly targetSubdir?: string;
      readonly merge?: boolean;
      readonly skipCidHydrate?: boolean;
    };

export function sanitizeTransferSubdir(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.split("/").includes(".") || trimmed.includes("..") || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(trimmed)) {
    throw new Error(`invalid transfer targetSubdir: ${raw}`);
  }
  return trimmed;
}

export function sha256HexOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function rawCidFromSha256Hex(sha256Hex: string): Cid {
  const clean = sha256Hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) throw new Error("invalid sha256 hex digest");
  const raw = new Uint8Array(36);
  raw.set([1, RAW, 0x12, 32], 0);
  raw.set(Buffer.from(clean, "hex"), 4);
  return Cid.fromBytes(raw);
}

export function normalizeWorkspaceRelPath(rawPath: string, paths: path.PlatformPath): string {
  const trimmed = rawPath
    .trim()
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  if (!trimmed || trimmed === "." || trimmed.includes("\u0000")) {
    throw new Error("invalid workspace relative path");
  }
  if (trimmed.startsWith("/") || trimmed.split("/").includes("..")) {
    throw new Error(`workspace path "${rawPath}" escapes /workspace`);
  }
  const normalized = paths.normalize(trimmed);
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
  if (relPath === "MEMORY.md" || relPath === "shared/MEMORY.md" || /^bots\/[^/]+\/MEMORY\.md$/.test(relPath)) return false;
  return !/^(?:bots\/[^/]+\/)?\.(?:pi|pol)(?:\/|$)/.test(relPath);
}

interface ValidatedTarInfo {
  readonly cleanTar: Buffer;
  readonly headerCount: number;
  readonly totalBytes: number;
  readonly manifestJson?: string;
  readonly hasTeamRoots: boolean;
  readonly hasExternalizableRegularFile: boolean;
}

const inspectTarArchive = (tarBytes: Uint8Array, maxBytes: number, posixPath: path.PlatformPath, maxEntries = 16_384): ValidatedTarInfo => {
  if (tarBytes.byteLength < 512 || tarBytes.byteLength > maxBytes || tarBytes.byteLength % 512 !== 0) {
    throw new Error("invalid tar archive size");
  }
  const utf8Fatal = new TextDecoder("utf-8", { fatal: true });
  const posixUstarMagic = Buffer.from("ustar\0", "ascii");
  const oldGnuMagic = Buffer.from("ustar  \0", "ascii");
  const allowedPaxKeys = new Set([
    "path",
    "linkpath",
    "size",
    "mtime",
    "atime",
    "ctime",
    "uid",
    "gid",
    "uname",
    "gname",
    "comment",
    "charset",
    "LIBARCHIVE.creationtime",
    "SCHILY.fflags",
    "SCHILY.dev",
    "SCHILY.ino",
    "SCHILY.nlink",
  ]);
  const isAllowedPaxKey = (key: string): boolean => {
    if (allowedPaxKeys.has(key)) return true;
    if (key.startsWith("LIBARCHIVE.xattr.") && key.length > "LIBARCHIVE.xattr.".length) return true;
    if (key.startsWith("SCHILY.xattr.") && key.length > "SCHILY.xattr.".length) return true;
    return false;
  };
  const readStr = (buf: Uint8Array): string => {
    const zero = buf.indexOf(0);
    return Buffer.from(zero >= 0 ? buf.subarray(0, zero) : buf).toString("utf8");
  };
  const readStrictLongStr = (buf: Uint8Array, label: string): string => {
    const zero = buf.indexOf(0);
    if (zero >= 0) {
      for (let i = zero; i < buf.byteLength; i++) {
        if (buf[i] !== 0) throw new Error(`invalid tar gnu ${label}`);
      }
    }
    let decoded: string;
    try {
      decoded = utf8Fatal.decode(zero >= 0 ? buf.subarray(0, zero) : buf);
    } catch {
      throw new Error(`invalid tar gnu ${label} encoding`);
    }
    if (!decoded) throw new Error(`empty tar gnu ${label}`);
    return decoded;
  };
  const readOctalField = (field: Uint8Array, allowEmpty: boolean): number => {
    if (((field[0] ?? 0) & 0x80) !== 0) {
      throw new Error("unsupported tar binary numeric field");
    }
    const zero = field.indexOf(0);
    const slice = zero >= 0 ? field.subarray(0, zero) : field;
    const raw = Buffer.from(slice).toString("ascii");
    const trimmed = raw.replace(/^ +| +$/g, "");
    if (trimmed === "") {
      if (allowEmpty) return 0;
      throw new Error("empty tar octal field");
    }
    if (!/^[0-7]+$/.test(trimmed)) throw new Error("invalid tar octal field");
    return Number.parseInt(trimmed, 8);
  };
  const inspectHeaderFormat = (header: Uint8Array): "ustar" | "oldgnu" | "v7" => {
    const magic8 = header.subarray(257, 265);
    let allZeroMagic = true;
    for (let i = 0; i < 8; i++) {
      if (magic8[i] !== 0) {
        allZeroMagic = false;
        break;
      }
    }
    if (allZeroMagic) return "v7";
    if (Buffer.from(magic8).equals(oldGnuMagic)) {
      for (let i = 369; i < 512; i++) {
        if (header[i] !== 0) throw new Error("unsupported gnu tar extension");
      }
      return "oldgnu";
    }
    if (Buffer.from(header.subarray(257, 263)).equals(posixUstarMagic)) {
      const v0 = header[263] ?? 0;
      const v1 = header[264] ?? 0;
      const validVersion = (v0 === 0x30 && v1 === 0x30) || (v0 === 0 && v1 === 0);
      if (!validVersion) throw new Error("unsupported tar ustar version");
      for (let i = 500; i < 512; i++) {
        if (header[i] !== 0) throw new Error("unsupported tar header trailer");
      }
      return "ustar";
    }
    throw new Error("unsupported tar header magic");
  };
  const parsePax = (buf: Uint8Array): { readonly path?: string; readonly linkpath?: string; readonly size?: string } => {
    if (buf.byteLength === 0) throw new Error("empty tar pax payload");
    const seenKeys = new Set<string>();
    let pathVal: string | undefined;
    let linkVal: string | undefined;
    let sizeVal: string | undefined;
    let pos = 0;
    while (pos < buf.byteLength) {
      const space = buf.indexOf(0x20, pos);
      if (space <= pos) throw new Error("invalid tar pax record");
      const lenStr = Buffer.from(buf.subarray(pos, space)).toString("ascii");
      if (!/^[1-9]\d*$/.test(lenStr)) throw new Error("invalid tar pax record length");
      const len = Number.parseInt(lenStr, 10);
      if (!Number.isSafeInteger(len) || len <= space - pos + 3 || pos + len > buf.byteLength || buf[pos + len - 1] !== 0x0a) {
        throw new Error("invalid tar pax record bounds");
      }
      const recEnd = pos + len - 1;
      const eq = buf.indexOf(0x3d, space + 1);
      if (eq <= space + 1 || eq >= recEnd) throw new Error("invalid tar pax key");
      const keyBytes = buf.subarray(space + 1, eq);
      for (let i = 0; i < keyBytes.byteLength; i++) {
        const b = keyBytes[i] ?? 0;
        if (b <= 0x20 || b >= 0x7f) throw new Error("invalid tar pax key");
      }
      const key = Buffer.from(keyBytes).toString("ascii");
      if (seenKeys.has(key)) throw new Error(`duplicate tar pax key: ${key}`);
      seenKeys.add(key);
      if (!isAllowedPaxKey(key)) throw new Error(`unsupported tar pax key: ${key}`);
      if (key === "path" || key === "linkpath" || key === "size") {
        const valBytes = buf.subarray(eq + 1, recEnd);
        if (valBytes.byteLength === 0) throw new Error(`empty tar pax ${key}`);
        if (valBytes.includes(0)) throw new Error(`invalid tar pax ${key}`);
        let decoded: string;
        try {
          decoded = utf8Fatal.decode(valBytes);
        } catch {
          throw new Error(`invalid tar pax ${key} encoding`);
        }
        if (key === "path") pathVal = decoded;
        else if (key === "linkpath") linkVal = decoded;
        else sizeVal = decoded;
      }
      pos += len;
    }
    if (pos !== buf.byteLength) throw new Error("invalid tar pax payload bounds");
    return {
      ...(pathVal !== undefined ? { path: pathVal } : {}),
      ...(linkVal !== undefined ? { linkpath: linkVal } : {}),
      ...(sizeVal !== undefined ? { size: sizeVal } : {}),
    };
  };
  const normRel = (raw: string): string => {
    const t = raw
      .trim()
      .replace(/^(?:\.\/)+/, "")
      .replace(/\/+$/, "");
    if (!t || t === "." || t.includes("\u0000") || t.startsWith("/") || t.split("/").includes("..")) {
      throw new Error(`workspace path "${raw}" escapes /workspace`);
    }
    const n = posixPath.normalize(t);
    if (n === "." || n === ".." || n.startsWith("/") || n.startsWith("../") || n.includes("/../")) {
      throw new Error(`workspace path "${raw}" escapes /workspace`);
    }
    return n;
  };

  const seenPaths: string[] = [];
  const symlinkTargets = new Map<string, string>();
  const regularFiles = new Set<string>();
  const regularSizes = new Map<string, number>();
  let manifestJson: string | undefined;
  let hasTeamRoots = false;
  let offset = 0;
  let headerCount = 0;
  let totalBytes = 0;
  let hasPax = false;
  let nextLongName: string | undefined;
  let nextLongLink: string | undefined;
  let paxPath: string | undefined;
  let paxLink: string | undefined;
  let paxSize: number | undefined;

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

    headerCount += 1;
    if (headerCount > maxEntries) {
      throw new Error("tar archive exceeds entry limit");
    }

    const expectedChk = readOctalField(header.subarray(148, 156), false);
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

    const headerFormat = inspectHeaderFormat(header);
    const flagByte = header[156] ?? 0;
    const typeflag = flagByte === 0 ? "0" : String.fromCharCode(flagByte);
    if (typeflag === "g") {
      throw new Error("unsupported global tar pax header");
    }
    const isMetaHeader = typeflag === "L" || typeflag === "K" || typeflag === "x";
    if (isMetaHeader && paxSize !== undefined) {
      throw new Error("conflicting tar extended headers");
    }

    const headerSize = readOctalField(header.subarray(124, 136), true);
    const size = isMetaHeader ? headerSize : (paxSize ?? headerSize);
    if (!isMetaHeader && paxSize !== undefined && headerSize !== 0 && headerSize !== paxSize) {
      throw new Error("mismatched tar pax size");
    }
    if (!isMetaHeader) paxSize = undefined;
    if (!Number.isInteger(size) || size < 0 || size > maxBytes) {
      throw new Error("invalid tar entry size");
    }
    totalBytes += size;
    if (totalBytes > maxBytes) {
      throw new Error("tar archive exceeds transfer limit");
    }

    const dataStart = offset + 512;
    const nextOffset = dataStart + Math.ceil(size / 512) * 512;
    if (nextOffset > tarBytes.byteLength) throw new Error("truncated tar archive");
    const payload = tarBytes.subarray(dataStart, dataStart + size);

    if (typeflag === "L") {
      if (hasPax || nextLongName !== undefined) throw new Error("conflicting tar extended headers");
      nextLongName = readStrictLongStr(payload, "longname");
      offset = nextOffset;
      continue;
    }
    if (typeflag === "K") {
      if (hasPax || nextLongLink !== undefined) throw new Error("conflicting tar extended headers");
      nextLongLink = readStrictLongStr(payload, "longlink");
      offset = nextOffset;
      continue;
    }
    if (typeflag === "x") {
      if (hasPax || nextLongName !== undefined || nextLongLink !== undefined) {
        throw new Error("conflicting tar extended headers");
      }
      hasPax = true;
      const pax = parsePax(payload);
      if (pax.path !== undefined) paxPath = pax.path;
      if (pax.linkpath !== undefined) paxLink = pax.linkpath;
      if (pax.size !== undefined) {
        if (!/^\d+$/.test(pax.size)) throw new Error("invalid tar pax size");
        const parsedSize = Number.parseInt(pax.size, 10);
        if (!Number.isSafeInteger(parsedSize) || parsedSize < 0 || parsedSize > maxBytes) {
          throw new Error("invalid tar pax size");
        }
        paxSize = parsedSize;
      }
      offset = nextOffset;
      continue;
    }
    if (typeflag !== "0" && typeflag !== "5" && typeflag !== "2" && typeflag !== "1") {
      throw new Error(`unsupported tar entry type: ${typeflag}`);
    }
    if (typeflag !== "0" && size !== 0) {
      throw new Error("non-zero size on non-regular tar entry");
    }

    const name = readStr(header.subarray(0, 100));
    const prefix = headerFormat === "ustar" ? readStr(header.subarray(345, 500)) : "";
    if (prefix && !name) {
      throw new Error("invalid tar ustar prefix without name");
    }
    const rawPath = paxPath ?? nextLongName ?? (prefix ? `${prefix}/${name}` : name);
    const linkname = paxLink ?? nextLongLink ?? readStr(header.subarray(157, 257));
    hasPax = false;
    paxPath = undefined;
    paxLink = undefined;
    nextLongName = undefined;
    nextLongLink = undefined;

    if (!rawPath || rawPath.startsWith("/") || rawPath.includes("\u0000")) {
      throw new Error(`workspace path "${rawPath}" escapes /workspace`);
    }
    const stripped = rawPath.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
    if (stripped === "" || stripped === ".") {
      if (typeflag !== "5") throw new Error("invalid root tar entry");
      offset = nextOffset;
      continue;
    }

    const relPath = normRel(stripped);
    seenPaths.push(relPath);
    if (typeflag === "2") {
      if (!linkname || linkname.includes("\u0000") || linkname.startsWith("/")) {
        throw new Error(`tar symlink "${rawPath}" escapes workspace`);
      }
      const resolvedLink = posixPath.normalize(posixPath.join(posixPath.dirname(relPath), linkname));
      if (resolvedLink === ".." || resolvedLink.startsWith("../") || resolvedLink.startsWith("/")) {
        throw new Error(`tar symlink "${rawPath}" escapes workspace`);
      }
      regularFiles.delete(relPath);
      regularSizes.delete(relPath);
      symlinkTargets.set(relPath, linkname);
    } else if (typeflag === "1") {
      if (symlinkTargets.has(relPath)) throw new Error(`tar hardlink "${rawPath}" overwrites symlink`);
      if (!linkname || linkname.startsWith("/")) throw new Error(`tar hardlink "${rawPath}" escapes workspace`);
      const targetRel = normRel(linkname);
      if (!regularFiles.has(targetRel)) throw new Error(`tar hardlink "${rawPath}" references missing file`);
      seenPaths.push(targetRel);
      regularFiles.add(relPath);
      regularSizes.set(relPath, regularSizes.get(targetRel) ?? 0);
    } else if (typeflag === "0") {
      if (symlinkTargets.has(relPath)) throw new Error(`tar file "${rawPath}" overwrites symlink`);
      regularFiles.add(relPath);
      regularSizes.set(relPath, size);
      if (relPath === ".pol/cid-files.json") {
        manifestJson = Buffer.from(payload).toString("utf8");
      }
    } else {
      if (symlinkTargets.has(relPath)) throw new Error(`tar directory "${rawPath}" overwrites symlink`);
      regularFiles.delete(relPath);
      regularSizes.delete(relPath);
    }

    if (
      relPath !== ".pol/cid-files.json" &&
      (relPath === "bots" || relPath.startsWith("bots/") || relPath === "shared" || relPath.startsWith("shared/"))
    ) {
      hasTeamRoots = true;
    }
    offset = nextOffset;
  }

  if (
    hasPax ||
    nextLongName !== undefined ||
    nextLongLink !== undefined ||
    paxPath !== undefined ||
    paxLink !== undefined ||
    paxSize !== undefined
  ) {
    throw new Error("dangling tar extended header");
  }
  if (symlinkTargets.size > 0) {
    for (const relPath of seenPaths) {
      let slash = relPath.indexOf("/");
      while (slash !== -1) {
        if (symlinkTargets.has(relPath.slice(0, slash))) {
          throw new Error(`workspace entry "${relPath}" traverses symlinked directory`);
        }
        slash = relPath.indexOf("/", slash + 1);
      }
    }
    for (const [symPath, target] of symlinkTargets) {
      const cur = symPath.includes("/") ? symPath.slice(0, symPath.lastIndexOf("/")).split("/") : [];
      const queue = target.split("/");
      let hops = 0;
      while (queue.length > 0) {
        const seg = queue.shift() ?? "";
        if (!seg || seg === ".") continue;
        if (seg === "..") {
          if (cur.length === 0) throw new Error(`tar symlink "${symPath}" escapes workspace`);
          cur.pop();
          continue;
        }
        cur.push(seg);
        const nextTarget = symlinkTargets.get(cur.join("/"));
        if (nextTarget !== undefined) {
          hops += 1;
          if (hops > 32) throw new Error(`tar symlink loop at "${symPath}"`);
          cur.pop();
          queue.unshift(...nextTarget.split("/"));
        }
      }
    }
  }

  let hasExternalizableRegularFile = false;
  for (const [relPath, fileSize] of regularSizes) {
    if (fileSize >= 65_536 && !/^(?:bots\/[^/]+\/)?\.(?:pi|pol)(?:\/|$)/.test(relPath)) {
      hasExternalizableRegularFile = true;
      break;
    }
  }
  const cleanTar =
    offset + 1024 <= tarBytes.byteLength && tarBytes.subarray(offset, offset + 1024).every((byte) => byte === 0)
      ? Buffer.from(tarBytes.buffer, tarBytes.byteOffset, offset + 1024)
      : Buffer.concat([tarBytes.subarray(0, offset), Buffer.alloc(1024)]);
  return {
    cleanTar,
    headerCount,
    totalBytes,
    ...(manifestJson !== undefined ? { manifestJson } : {}),
    hasTeamRoots,
    hasExternalizableRegularFile,
  };
};

function isLargeHostInputPath(relPath: string, size: number, threshold = LARGE_INPUT_CHECKPOINT_SKIP_BYTES): boolean {
  const clean = relPath.replace(/^(?:\.\/)+/, "");
  return size > threshold && /^(?:bots\/[^/]+\/)?inputs\//.test(clean);
}

const transferLimits = {
  maxBytes: MAX_WORKSPACE_TRANSFER_BYTES,
  maxEntries: MAX_WORKSPACE_ARCHIVE_ENTRIES,
  minCidBytes: WORKSPACE_CID_MIN_BYTES,
  largeInputSkipBytes: LARGE_INPUT_CHECKPOINT_SKIP_BYTES,
  cacheSig: CACHE_DIRECTORY_SIGNATURE,
  maxTagBytes: MAX_CACHE_DIRECTORY_TAG_BYTES,
};

const transferRules = {
  validateTar: inspectTarArchive,
  packArchive: packWorkspaceDirectory,
  normalizePath: normalizeWorkspaceRelPath,
  sanitizeSubdir: sanitizeTransferSubdir,
  manifestEntries,
  isExternalizable: isExternalizableWorkspacePath,
  isLargeHostInput: isLargeHostInputPath,
  writableDirs: ensureOwnerWritableDirs,
  skipFile: isExcludedWorkspaceArchivePath,
};
const transferTools = { fs, path, zlib, execFileSync, createHash, ...transferRules };

type PortableTransferDeps = typeof transferLimits &
  typeof transferTools & {
    readonly fetchFn: typeof fetch;
    readonly localPull?: { archive: Uint8Array; readBlob: (cid: string, size: number) => Uint8Array };
    readonly signal?: AbortSignal;
    readonly workspaceDir: string;
    readonly tmpRoot: string;
    readonly endpoint: WorkspaceTransfer;
  };

const runPortableWorkspaceTransfer = async (deps: PortableTransferDeps): Promise<void> => {
  const { fs, path: p, zlib, endpoint, maxBytes, maxEntries, minCidBytes, largeInputSkipBytes, cacheSig, maxTagBytes } = deps;
  const baseUrl = (endpoint.mode === "disk" ? "" : endpoint.url).replace(/\/+$/, "");
  const authHeaders = { authorization: `Bearer ${endpoint.mode === "disk" ? "" : endpoint.token}` };
  const tarEnv = { ...process.env, COPYFILE_DISABLE: "1" };
  const cidManifest = ".pol/cid-files.json";
  const sha256 = (buf: Uint8Array): string => deps.createHash("sha256").update(buf).digest("hex");
  const noSymAnc = (root: string, rel: string): void => {
    const parts = rel.split("/");
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      if (!seg) continue;
      cur = p.join(cur, seg);
      if (fs.lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error(`workspace entry "${rel}" traverses symlinked directory`);
      }
    }
  };
  if (endpoint.mode === "pull" || endpoint.mode === "disk") {
    const reqInit = deps.signal ? { method: "GET", headers: authHeaders, signal: deps.signal } : { method: "GET", headers: authHeaders };
    let archiveBytes: Uint8Array;
    let exp = endpoint.expectedSha256;
    if (deps.localPull) {
      archiveBytes = deps.localPull.archive;
    } else if (endpoint.mode === "disk") {
      if (!/^pol-ckpt\.tar\.zst\.[0-9a-f-]{36}$/.test(endpoint.file)) throw new Error("invalid checkpoint path");
      const archivePath = p.join(deps.tmpRoot, endpoint.file);
      const st = fs.lstatSync(archivePath);
      if (!st.isFile() || st.size > maxBytes) throw new Error("invalid checkpoint archive");
      archiveBytes = fs.readFileSync(archivePath);
      fs.rmSync(archivePath);
    } else {
      const res = await deps.fetchFn(`${baseUrl}/archive`, reqInit);
      if (!res.ok) throw new Error(`workspace archive pull failed (${res.status})`);
      archiveBytes = new Uint8Array(await res.arrayBuffer());
      exp ??= res.headers.get("x-pol-sha256") ?? undefined;
    }
    if (archiveBytes.byteLength > maxBytes) throw new Error("workspace archive exceeds transfer limit");
    if (exp && sha256(archiveBytes) !== String(exp).toLowerCase()) throw new Error("workspace archive SHA-256 mismatch");
    const { cleanTar, headerCount, totalBytes, manifestJson } = deps.validateTar(
      zlib.zstdDecompressSync(archiveBytes, { maxOutputLength: maxBytes }),
      maxBytes,
      p.posix,
      maxEntries,
    );

    fs.mkdirSync(deps.tmpRoot, { recursive: true });
    const stageDir = fs.mkdtempSync(p.join(deps.tmpRoot, "pol-restore-"));
    try {
      deps.execFileSync("tar", ["--no-same-owner", "-xf", "-", "-C", stageDir], {
        input: cleanTar,
        env: tarEnv,
        maxBuffer: maxBytes,
        stdio: ["pipe", "pipe", "pipe"],
      });
      deps.writableDirs(stageDir, fs, p);
      let skippedCidEntries: WorkspaceCidFileEntry[] = [];
      if (manifestJson !== undefined) {
        const entries = deps.manifestEntries(manifestJson, deps);
        const skipHydrate = endpoint.mode === "disk" && endpoint.skipCidHydrate === true;
        if (
          (deps.localPull || skipHydrate) &&
          (entries.length + headerCount > maxEntries || entries.reduce((total, item) => total + item.size, totalBytes) > maxBytes)
        ) {
          throw new Error("expanded workspace exceeds transfer limits");
        }
        fs.rmSync(p.join(stageDir, cidManifest), { force: true });
        if (skipHydrate) {
          skippedCidEntries = entries;
        } else {
          for (const { path: rel, cid, sha256: expected, size, mode } of entries) {
            deps.signal?.throwIfAborted();
            let bBytes: Uint8Array;
            if (deps.localPull) {
              bBytes = deps.localPull.readBlob(cid, size);
            } else {
              if (endpoint.mode === "disk") throw new Error("workspace blob transfer requires a connection");
              const bRes = await deps.fetchFn(`${baseUrl}/blob/${encodeURIComponent(cid)}`, reqInit);
              if (bRes.status === 404 && !endpoint.merge) continue;
              if (!bRes.ok) throw new Error(`workspace blob pull failed (${bRes.status})`);
              bBytes = new Uint8Array(await bRes.arrayBuffer());
            }
            if (bBytes.byteLength > maxBytes || bBytes.byteLength !== size || sha256(bBytes) !== expected) {
              throw new Error(`workspace blob integrity check failed for ${rel}`);
            }
            const dest = p.join(stageDir, ...rel.split("/"));
            if (!dest.startsWith(`${stageDir}/`)) throw new Error("blob destination escapes workspace");
            noSymAnc(stageDir, rel);
            fs.mkdirSync(p.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, bBytes, { flag: "wx", mode: mode & 0o777 });
            fs.chmodSync(dest, mode & 0o777);
          }
        }
      }

      const rawSub = deps.sanitizeSubdir(endpoint.targetSubdir) ?? "";
      const alreadyScoped = Boolean(rawSub && deps.workspaceDir.endsWith(`/${rawSub}`));
      const rootBase = alreadyScoped ? deps.workspaceDir.slice(0, -(rawSub.length + 1)) : deps.workspaceDir;
      if (fs.lstatSync(rootBase, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("workspace root is a symlink");
      if (rawSub) noSymAnc(rootBase, `${rawSub}/_`);
      const targetDir = rawSub && !alreadyScoped ? p.join(deps.workspaceDir, ...rawSub.split("/")) : deps.workspaceDir;
      fs.mkdirSync(targetDir, { recursive: true });
      if (endpoint.merge) {
        if (!rawSub) throw new Error("missing assistant workspace");
        const conflicts: { original: string; recovered: string }[] = [];
        let backup: string | undefined;
        const merge = (dir: string) => {
          for (const name of fs.readdirSync(p.join(stageDir, dir)).sort()) {
            const rel = p.join(dir, name);
            const incoming = p.join(stageDir, rel);
            let dest = p.join(targetDir, rel);
            const existing = fs.lstatSync(dest, { throwIfNoEntry: false });
            if (existing) {
              const saved = fs.lstatSync(incoming);
              if (saved.isSymbolicLink() && existing.isSymbolicLink() && fs.readlinkSync(incoming) === fs.readlinkSync(dest)) continue;
              if (saved.isDirectory() && existing.isDirectory()) {
                merge(rel);
                continue;
              }
              if (
                saved.isFile() &&
                existing.isFile() &&
                saved.size === existing.size &&
                saved.mode === existing.mode &&
                sha256(fs.readFileSync(incoming)) === sha256(fs.readFileSync(dest))
              )
                continue;
              backup ??= fs.mkdtempSync(p.join(targetDir, "Recovered-"));
              dest = p.join(backup, "files", rel);
              fs.mkdirSync(p.dirname(dest), { recursive: true });
              conflicts.push({ original: rel, recovered: dest.slice(targetDir.length + 1) });
            }
            fs.cpSync(incoming, dest, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
          }
        };
        merge("");
        if (backup) fs.writeFileSync(p.join(backup, "conflicts.json"), JSON.stringify(conflicts, null, 2), { flag: "wx", mode: 0o600 });
        return;
      }
      let preserveDir: string | undefined;
      const preserved: Array<{ readonly temp: string; readonly rel: string; readonly mode: number }> = [];
      try {
        if (skippedCidEntries.length > 0) {
          for (let idx = 0; idx < skippedCidEntries.length; idx++) {
            const item = skippedCidEntries[idx];
            if (!item) continue;
            try {
              noSymAnc(targetDir, item.path);
              const existing = p.join(targetDir, ...item.path.split("/"));
              if (!existing.startsWith(`${targetDir}/`)) continue;
              const st = fs.lstatSync(existing, { throwIfNoEntry: false });
              if (!st?.isFile() || st.size !== item.size) continue;
              if (sha256(fs.readFileSync(existing)) !== item.sha256) continue;
              preserveDir ??= fs.mkdtempSync(p.join(targetDir, ".pol-stage-"));
              const savedTemp = p.join(preserveDir, String(idx));
              fs.renameSync(existing, savedTemp);
              preserved.push({ temp: savedTemp, rel: item.path, mode: item.mode });
            } catch {}
          }
        }
        const preserveName = preserveDir ? p.basename(preserveDir) : undefined;
        for (const old of fs.readdirSync(targetDir)) {
          if (old === preserveName) continue;
          fs.rmSync(p.join(targetDir, old), { recursive: true, force: true });
        }
        for (const nxt of fs.readdirSync(stageDir)) {
          const src = p.join(stageDir, nxt);
          const dst = p.join(targetDir, nxt);
          try {
            fs.renameSync(src, dst);
          } catch {
            fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
          }
        }
        for (const item of preserved) {
          const dst = p.join(targetDir, ...item.rel.split("/"));
          if (!dst.startsWith(`${targetDir}/`)) continue;
          noSymAnc(targetDir, item.rel);
          if (fs.lstatSync(dst, { throwIfNoEntry: false })) continue;
          fs.mkdirSync(p.dirname(dst), { recursive: true });
          fs.chmodSync(item.temp, item.mode & 0o777);
          fs.renameSync(item.temp, dst);
        }
      } finally {
        if (preserveDir) fs.rmSync(preserveDir, { recursive: true, force: true });
      }
    } finally {
      deps.writableDirs(stageDir, fs, p);
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
    return;
  }

  if (endpoint.mode !== "push") throw new Error("unknown transfer mode");
  if (!fs.existsSync(deps.workspaceDir) || fs.readdirSync(deps.workspaceDir).length === 0) {
    throw new Error("workspace is empty");
  }
  const skipArc = deps.skipFile;
  const isTagged = (dir: string): boolean => {
    const tag = p.join(dir, "CACHEDIR.TAG");
    const st = fs.lstatSync(tag, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size >= maxTagBytes) return false;
    try {
      return fs.readFileSync(tag).subarray(0, cacheSig.length).toString("utf8") === cacheSig;
    } catch {
      return false;
    }
  };

  fs.mkdirSync(deps.tmpRoot, { recursive: true });
  const packDir = fs.mkdtempSync(p.join(deps.tmpRoot, "pol-pack-"));
  try {
    const cands: Array<{
      readonly path: string;
      readonly fullPath: string;
      readonly dstPath: string;
      readonly sha256: string;
      readonly size: number;
      readonly mode: number;
    }> = [];
    const linkOrCopy = (src: string, dst: string, mode: number): void => {
      fs.mkdirSync(p.dirname(dst), { recursive: true });
      try {
        fs.linkSync(src, dst);
      } catch {
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, mode & 0o777 || 0o644);
      }
    };
    const walk = (dir: string, pre: string): void => {
      const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        const full = p.join(dir, ent.name);
        const rel = pre ? `${pre}/${ent.name}` : ent.name;
        if (rel === cidManifest || rel.endsWith(`/${cidManifest}`)) continue;
        const st = fs.lstatSync(full);
        if (skipArc(rel, st.isDirectory())) continue;
        const dst = p.join(packDir, ...rel.split("/"));
        if (st.isDirectory()) {
          if (isTagged(full)) continue;
          fs.mkdirSync(dst, { recursive: true, mode: (st.mode & 0o777 || 0o755) | 0o700 });
          walk(full, rel);
        } else if (st.isSymbolicLink()) {
          fs.mkdirSync(p.dirname(dst), { recursive: true });
          fs.symlinkSync(fs.readlinkSync(full), dst);
        } else if (st.isFile()) {
          if (deps.isLargeHostInput(rel, st.size, largeInputSkipBytes)) continue;
          if (st.size >= minCidBytes && deps.isExternalizable(rel)) {
            const buf = fs.readFileSync(full);
            cands.push({ path: rel, fullPath: full, dstPath: dst, sha256: sha256(buf), size: buf.byteLength, mode: st.mode & 0o777 });
          } else {
            linkOrCopy(full, dst, st.mode);
          }
        }
      }
    };
    walk(deps.workspaceDir, "");

    const cidEntries: WorkspaceCidFileEntry[] = [];
    if (cands.length > 0) {
      const checkRes = await deps.fetchFn(`${baseUrl}/check`, {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ files: cands.map((c) => ({ path: c.path, sha256: c.sha256, size: c.size, mode: c.mode })) }),
        ...(deps.signal ? { signal: deps.signal } : {}),
      });
      if (!checkRes.ok) throw new Error(`workspace cid check failed (${checkRes.status})`);
      const checkBody = (await checkRes.json()) as { files?: Array<{ path?: unknown; cid?: unknown; needUpload?: unknown }> } | null;
      const byPath = new Map<string, { readonly cid: string; readonly needUpload: boolean }>();
      for (const item of Array.isArray(checkBody?.files) ? checkBody.files : []) {
        if (item && typeof item.path === "string" && typeof item.cid === "string") {
          byPath.set(item.path, { cid: item.cid, needUpload: item.needUpload !== false });
        }
      }
      const uploaded = new Set<string>();
      for (const cand of cands) {
        const decision = byPath.get(cand.path);
        if (!decision) {
          linkOrCopy(cand.fullPath, cand.dstPath, cand.mode);
          continue;
        }
        if (decision.needUpload && !uploaded.has(cand.sha256)) {
          const upRes = await deps.fetchFn(`${baseUrl}/blob`, {
            method: "POST",
            headers: { ...authHeaders, "content-type": "application/octet-stream", "x-pol-sha256": cand.sha256 },
            body: fs.readFileSync(cand.fullPath),
            ...(deps.signal ? { signal: deps.signal } : {}),
          });
          if (!upRes.ok) throw new Error(`workspace blob upload failed (${upRes.status})`);
          uploaded.add(cand.sha256);
        }
        cidEntries.push({ path: cand.path, cid: decision.cid, sha256: cand.sha256, size: cand.size, mode: cand.mode });
      }
    }

    if (cidEntries.length > 0) {
      const mf = p.join(packDir, ".pol", "cid-files.json");
      fs.mkdirSync(p.dirname(mf), { recursive: true });
      fs.writeFileSync(mf, JSON.stringify({ v: 1, files: cidEntries }), { mode: 0o600 });
    }
    const tarZst = deps.packArchive(packDir, deps, tarEnv);
    const pushRes = await deps.fetchFn(`${baseUrl}/archive`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/octet-stream", "x-pol-sha256": sha256(tarZst) },
      body: tarZst,
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
    if (!pushRes.ok) throw new Error(`workspace archive upload failed (${pushRes.status})`);
  } finally {
    deps.writableDirs(packDir, fs, p);
    fs.rmSync(packDir, { recursive: true, force: true });
  }
};

function decompressAndInspectTarZst(archiveBytes: Uint8Array): ValidatedTarInfo {
  if (archiveBytes.byteLength === 0 || archiveBytes.byteLength > MAX_WORKSPACE_TRANSFER_BYTES) {
    throw new Error("invalid workspace archive size");
  }
  return inspectTarArchive(
    zlib.zstdDecompressSync(archiveBytes, { maxOutputLength: MAX_WORKSPACE_TRANSFER_BYTES }),
    MAX_WORKSPACE_TRANSFER_BYTES,
    posix,
    MAX_WORKSPACE_ARCHIVE_ENTRIES,
  );
}

function ensureOwnerWritableDirs(rootDir: string, files: typeof fs, paths: typeof path): void {
  if (!files.existsSync(rootDir)) return;
  for (const ent of files.readdirSync(rootDir, { withFileTypes: true })) {
    const full = paths.join(rootDir, ent.name);
    const st = files.lstatSync(full, { throwIfNoEntry: false });
    if (st?.isDirectory()) {
      if ((st.mode & 0o700) !== 0o700) files.chmodSync(full, (st.mode & 0o777) | 0o700);
      ensureOwnerWritableDirs(full, files, paths);
    }
  }
}

function manifestEntries(
  raw: string,
  deps: {
    path: typeof path;
    maxBytes: number;
    normalizePath: typeof normalizeWorkspaceRelPath;
    isExternalizable: typeof isExternalizableWorkspacePath;
  },
): WorkspaceCidFileEntry[] {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || !("files" in parsed) || !Array.isArray(parsed.files)) {
    throw new Error("invalid workspace CID manifest");
  }
  const out: WorkspaceCidFileEntry[] = [];
  const seenPaths = new Set<string>();
  for (const rec of parsed.files) {
    if (!rec || typeof rec !== "object") continue;
    const rawPath = typeof rec.path === "string" ? rec.path : "";
    const cid = typeof rec.cid === "string" ? rec.cid.trim() : "";
    const sha256 = typeof rec.sha256 === "string" ? rec.sha256.trim().toLowerCase() : "";
    const size = typeof rec.size === "number" && Number.isInteger(rec.size) && rec.size >= 0 ? rec.size : -1;
    const mode = typeof rec.mode === "number" && Number.isInteger(rec.mode) ? rec.mode : 0o644;
    if (!rawPath || !cid || !/^[0-9a-f]{64}$/.test(sha256) || size < 0 || size > deps.maxBytes) continue;
    let normalizedPath: string;
    try {
      normalizedPath = deps.normalizePath(rawPath, deps.path.posix);
    } catch {
      continue;
    }
    if (seenPaths.has(normalizedPath)) {
      throw new Error(`duplicate workspace CID manifest path: ${normalizedPath}`);
    }
    if (deps.isExternalizable(normalizedPath)) {
      seenPaths.add(normalizedPath);
      out.push({ path: normalizedPath, cid, sha256, size, mode });
    }
  }
  if (out.length !== parsed.files.length) throw new Error("invalid workspace CID manifest entry");
  return out;
}

function parseStrictCidManifest(raw: string): WorkspaceCidFileEntry[] {
  const entries = manifestEntries(raw, { ...transferTools, ...transferLimits });
  for (const file of entries) {
    if (rawCidFromSha256Hex(file.sha256).toString() !== file.cid) {
      throw new Error("invalid workspace CID manifest entry");
    }
  }
  return entries;
}

function parseCidManifestJson(raw: string): WorkspaceCidFileEntry[] {
  return manifestEntries(raw, { ...transferTools, ...transferLimits }).filter(
    (file) => rawCidFromSha256Hex(file.sha256).toString() === file.cid,
  );
}

export function extractArchiveCidManifest(archiveBytes: Uint8Array): WorkspaceCidFileEntry[] {
  const { headerCount, totalBytes, manifestJson } = decompressAndInspectTarZst(archiveBytes);
  if (!manifestJson) return [];
  const entries = parseStrictCidManifest(manifestJson);
  if (
    entries.length + headerCount > MAX_WORKSPACE_ARCHIVE_ENTRIES ||
    entries.reduce((total, item) => total + item.size, totalBytes) > MAX_WORKSPACE_TRANSFER_BYTES
  ) {
    throw new Error("expanded workspace exceeds transfer limits");
  }
  return entries;
}

export function verifyExportedArchiveCids(
  archiveBytes: Uint8Array,
  knownCids: readonly WorkspaceCidFileEntry[] = [],
): WorkspaceCidFileEntry[] {
  const entries = extractArchiveCidManifest(archiveBytes);
  if (entries.length === 0) return entries;
  const allowed = new Set(knownCids.map((item) => `${item.cid}:${item.sha256}:${item.size}`));
  for (const entry of entries) {
    if (!allowed.has(`${entry.cid}:${entry.sha256}:${entry.size}`)) {
      throw new Error("workspace export referenced unauthorized CID");
    }
  }
  return entries;
}

export function externalizeArchiveCids(archive: Uint8Array, putBlob: (bytes: Uint8Array) => KeptBlobRef | undefined): Uint8Array {
  const { cleanTar, manifestJson, hasExternalizableRegularFile } = decompressAndInspectTarZst(archive);
  const existing = manifestJson ? parseStrictCidManifest(manifestJson) : [];
  if (!hasExternalizableRegularFile) return archive;

  const stageDir = fs.mkdtempSync(join(tmpdir(), "pol-ext-"));
  try {
    execFileSync("tar", ["--no-same-owner", "-xf", "-", "-C", stageDir], {
      input: cleanTar,
      env: TAR_ENV,
      maxBuffer: MAX_WORKSPACE_TRANSFER_BYTES,
      stdio: ["pipe", "pipe", "pipe"],
    });
    ensureOwnerWritableDirs(stageDir, fs, path);
    fs.rmSync(join(stageDir, ...CID_MANIFEST_REL_PATH.split("/")), { force: true });

    const cidByPath = new Map<string, WorkspaceCidFileEntry>();
    for (const entry of existing) cidByPath.set(entry.path, entry);
    const storedBySha = new Map<string, KeptBlobRef | null>();
    let added = false;

    const walk = (dir: string, pre: string): void => {
      const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        const full = join(dir, ent.name);
        const rel = pre ? `${pre}/${ent.name}` : ent.name;
        const st = fs.lstatSync(full);
        if (st.isDirectory()) {
          cidByPath.delete(rel);
          walk(full, rel);
        } else if (st.isSymbolicLink()) {
          cidByPath.delete(rel);
        } else if (st.isFile()) {
          if (st.size >= WORKSPACE_CID_MIN_BYTES && isExternalizableWorkspacePath(rel)) {
            const mode = st.mode & 0o777;
            if ((mode & 0o400) === 0) fs.chmodSync(full, mode | 0o400);
            const bytes = new Uint8Array(fs.readFileSync(full));
            const sha256 = sha256HexOf(bytes);
            let kept = storedBySha.get(sha256);
            if (kept === undefined) {
              kept = putBlob(bytes) ?? null;
              storedBySha.set(sha256, kept);
            }
            if (kept) {
              cidByPath.set(rel, { path: rel, cid: kept.cid, sha256, size: bytes.byteLength, mode });
              fs.rmSync(full, { force: true });
              added = true;
            } else {
              cidByPath.delete(rel);
            }
          } else {
            cidByPath.delete(rel);
          }
        }
      }
    };
    walk(stageDir, "");
    if (!added) return archive;

    const cidEntries = [...cidByPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    if (cidEntries.length > 0) {
      const manifestDst = join(stageDir, ...CID_MANIFEST_REL_PATH.split("/"));
      fs.mkdirSync(dirname(manifestDst), { recursive: true });
      fs.writeFileSync(manifestDst, JSON.stringify({ v: 1, files: cidEntries }), { mode: 0o600 });
    }
    return packWorkspaceDirectory(stageDir, { ...transferTools, ...transferLimits }, TAR_ENV);
  } finally {
    ensureOwnerWritableDirs(stageDir, fs, path);
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

export function extractArchiveCidRefs(archiveBytes: Uint8Array, strict = false): Set<string> {
  const cids = new Set<string>();
  try {
    const { manifestJson } = decompressAndInspectTarZst(archiveBytes);
    if (!manifestJson) return cids;
    for (const item of parseCidManifestJson(manifestJson)) cids.add(item.cid);
  } catch (error) {
    if (strict) throw error;
    return cids;
  }
  return cids;
}

function packWorkspaceDirectory(
  dir: string,
  deps: { execFileSync: typeof execFileSync; zlib: typeof zlib; maxBytes: number },
  env: NodeJS.ProcessEnv,
) {
  const tarBytes = deps.execFileSync("tar", ["-cf", "-", "-C", dir, "."], {
    env,
    maxBuffer: deps.maxBytes,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const compressed = deps.zlib.zstdCompressSync(tarBytes);
  if (compressed.byteLength > deps.maxBytes) {
    throw new Error("compressed workspace archive exceeds transfer limit");
  }
  return compressed;
}

export function scopeBotWorkspaceArchive(archiveBytes: Uint8Array, botSubdir: string): Uint8Array {
  const cleanBotSubdir = sanitizeTransferSubdir(botSubdir);
  if (!cleanBotSubdir) return archiveBytes;
  const { cleanTar, manifestJson, hasTeamRoots } = decompressAndInspectTarZst(archiveBytes);
  const cidItems = manifestJson ? parseCidManifestJson(manifestJson) : [];
  const isTeamArchive = hasTeamRoots || cidItems.some((item) => item.path.startsWith("bots/") || item.path.startsWith("shared/"));
  if (!isTeamArchive) return archiveBytes;

  const stageDir = fs.mkdtempSync(join(tmpdir(), "pol-scope-"));
  try {
    execFileSync("tar", ["--no-same-owner", "-xf", "-", "-C", stageDir], {
      input: cleanTar,
      env: TAR_ENV,
      maxBuffer: MAX_WORKSPACE_TRANSFER_BYTES,
      stdio: ["pipe", "pipe", "pipe"],
    });
    ensureOwnerWritableDirs(stageDir, fs, path);
    fs.rmSync(join(stageDir, ...CID_MANIFEST_REL_PATH.split("/")), { force: true });
    let activeSubdir = cleanBotSubdir;
    if (cleanBotSubdir === "bots/demos") {
      const demosCandidate = join(stageDir, "bots", "demos");
      const polCandidate = join(stageDir, "bots", "pol");
      const hasDemosUserFiles =
        (fs.existsSync(demosCandidate) &&
          !fs.lstatSync(demosCandidate, { throwIfNoEntry: false })?.isSymbolicLink() &&
          fs.readdirSync(demosCandidate).some((name) => name !== ".pol" && name !== "MEMORY.md")) ||
        cidItems.some((item) => item.path.startsWith("bots/demos/"));
      const hasPolFiles =
        (fs.existsSync(polCandidate) &&
          !fs.lstatSync(polCandidate, { throwIfNoEntry: false })?.isSymbolicLink() &&
          fs.readdirSync(polCandidate).some((name) => name !== ".pol" && name !== "MEMORY.md")) ||
        cidItems.some((item) => item.path.startsWith("bots/pol/"));
      if (!hasDemosUserFiles && hasPolFiles) {
        activeSubdir = "bots/pol";
      }
    }
    let botDir = stageDir;
    for (const part of activeSubdir.split("/")) {
      botDir = join(botDir, part);
      if (fs.lstatSync(botDir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("workspace root traverses a symlink");
    }
    fs.mkdirSync(botDir, { recursive: true });
    const stripNestedCidManifests = (dir: string, pre: string): void => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, ent.name);
        const rel = pre ? `${pre}/${ent.name}` : ent.name;
        if (rel === CID_MANIFEST_REL_PATH || rel.endsWith(`/${CID_MANIFEST_REL_PATH}`)) {
          fs.rmSync(full, { recursive: true, force: true });
          continue;
        }
        const st = fs.lstatSync(full, { throwIfNoEntry: false });
        if (st?.isDirectory()) stripNestedCidManifests(full, rel);
      }
    };
    stripNestedCidManifests(botDir, "");
    const prefix = `${activeSubdir}/`;
    const scopedCids = cidItems
      .filter((item) => item.path.startsWith(prefix))
      .map((item) => ({ ...item, path: item.path.slice(prefix.length) }))
      .filter((item) => item.path.length > 0 && isExternalizableWorkspacePath(item.path));
    if (scopedCids.length > 0) {
      const manifestDst = join(botDir, ...CID_MANIFEST_REL_PATH.split("/"));
      if (fs.lstatSync(dirname(manifestDst), { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error("workspace manifest traverses a symlink");
      }
      fs.mkdirSync(dirname(manifestDst), { recursive: true });
      fs.writeFileSync(manifestDst, JSON.stringify({ v: 1, files: scopedCids }), { mode: 0o600 });
    }
    return packWorkspaceDirectory(botDir, { ...transferTools, ...transferLimits }, TAR_ENV);
  } finally {
    ensureOwnerWritableDirs(stageDir, fs, path);
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

export function executeWorkspacePull(
  workspaceDir: string,
  tmpParentDir: string,
  endpoint: WorkspaceTransfer,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  return runPortableWorkspaceTransfer({
    ...transferLimits,
    ...transferTools,
    fetchFn,
    ...(signal ? { signal } : {}),
    workspaceDir,
    tmpRoot: tmpParentDir,
    endpoint,
  });
}

export function executeWorkspacePush(
  workspaceDir: string,
  endpoint: SandboxTransferEndpoint,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  return runPortableWorkspaceTransfer({
    ...transferLimits,
    ...transferTools,
    fetchFn,
    ...(signal ? { signal } : {}),
    workspaceDir,
    tmpRoot: tmpdir(),
    endpoint,
  });
}

const VM_SKIP_FILE_EXPR = `((extra, staging) => (rel, isDir) => { const clean = rel.replace(/^(?:\\.\\/)+/, ""); return clean === "MEMORY.md" || clean === "shared/MEMORY.md" || /^bots\\/[^/]+\\/MEMORY\\.md$/.test(clean) || clean === ".pol/MEMORY.md" || clean.endsWith("/.pol/MEMORY.md") || clean === ".pol/SHARED_MEMORY.md" || clean.endsWith("/.pol/SHARED_MEMORY.md") || clean === ".pol/plugins.json" || clean.endsWith("/.pol/plugins.json") || clean === ".pol/cid-files.json" || clean.endsWith("/.pol/cid-files.json") || clean.split("/").some((seg) => extra.has(seg) || staging.test(seg)) || shouldSkipPortableWorkspaceFile(clean, isDir); })(new Set(${JSON.stringify(EXTRA_EXCLUDED_SEGMENTS)}), new RegExp(${JSON.stringify(TRANSFER_STAGING_SEGMENT.source)}))`;

function buildVmExportStageScript(): string {
  return [
    'import { createHash } from "node:crypto";',
    'import * as fs from "node:fs";',
    'import * as path from "node:path";',
    PORTABLE_SKIP_POLICY_JS,
    `const skipFile = ${VM_SKIP_FILE_EXPR};`,
    `const minCidBytes = ${WORKSPACE_CID_MIN_BYTES};`,
    `const largeInputSkipBytes = ${LARGE_INPUT_CHECKPOINT_SKIP_BYTES};`,
    `const isExternalizable = ${isExternalizableWorkspacePath.toString()};`,
    `const isLargeHostInput = ${isLargeHostInputPath.toString()};`,
    'const wsDir = process.env.POL_XFER_WS || "/workspace";',
    'const tmpRoot = process.env.POL_XFER_TMP || "/tmp";',
    "const knownBySize = new Map();",
    "const knownFile = process.env.POL_EXPORT_KNOWN_CIDS;",
    "if (knownFile) {",
    '  const parsed = JSON.parse(fs.readFileSync(knownFile, "utf8"));',
    "  if (Array.isArray(parsed)) {",
    "    for (const item of parsed) {",
    '      if (!item || typeof item !== "object") continue;',
    '      const cid = typeof item.cid === "string" ? item.cid.trim() : "";',
    '      const sha256 = typeof item.sha256 === "string" ? item.sha256.trim().toLowerCase() : "";',
    '      const size = typeof item.size === "number" && Number.isInteger(item.size) ? item.size : -1;',
    "      if (!cid || !/^[0-9a-f]{64}$/.test(sha256) || size < minCidBytes) continue;",
    "      let bySha = knownBySize.get(size);",
    "      if (!bySha) { bySha = new Map(); knownBySize.set(size, bySha); }",
    "      bySha.set(sha256, cid);",
    "    }",
    "  }",
    "}",
    "fs.mkdirSync(tmpRoot, { recursive: true });",
    'const packDir = fs.mkdtempSync(path.join(tmpRoot, "pol-export-"));',
    "const cidEntries = [];",
    "const isTagged = (dir) => {",
    '  const tag = path.join(dir, "CACHEDIR.TAG");',
    "  const st = fs.lstatSync(tag, { throwIfNoEntry: false });",
    "  if (!st?.isFile() || st.size >= MAX_CACHE_DIRECTORY_TAG_BYTES) return false;",
    "  try {",
    '    return fs.readFileSync(tag).subarray(0, CACHE_DIRECTORY_SIGNATURE.length).toString("utf8") === CACHE_DIRECTORY_SIGNATURE;',
    "  } catch {",
    "    return false;",
    "  }",
    "};",
    "const linkOrCopy = (src, dst, mode) => {",
    "  fs.mkdirSync(path.dirname(dst), { recursive: true });",
    "  try {",
    "    fs.linkSync(src, dst);",
    "  } catch {",
    "    fs.copyFileSync(src, dst);",
    "    fs.chmodSync(dst, mode & 0o777 || 0o644);",
    "  }",
    "};",
    "const walk = (dir, pre) => {",
    "  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));",
    "  for (const ent of entries) {",
    "    const full = path.join(dir, ent.name);",
    "    const rel = pre ? `${pre}/${ent.name}` : ent.name;",
    '    if (rel === ".pol/cid-files.json" || rel.endsWith("/.pol/cid-files.json")) continue;',
    "    const st = fs.lstatSync(full);",
    "    if (skipFile(rel, st.isDirectory())) continue;",
    '    const dst = path.join(packDir, ...rel.split("/"));',
    "    if (st.isDirectory()) {",
    "      if (isTagged(full)) continue;",
    "      fs.mkdirSync(dst, { recursive: true, mode: (st.mode & 0o777 || 0o755) | 0o700 });",
    "      walk(full, rel);",
    "    } else if (st.isSymbolicLink()) {",
    "      fs.mkdirSync(path.dirname(dst), { recursive: true });",
    "      fs.symlinkSync(fs.readlinkSync(full), dst);",
    "    } else if (st.isFile()) {",
    "      if (isLargeHostInput(rel, st.size, largeInputSkipBytes)) continue;",
    "      const bySha = st.size >= minCidBytes && isExternalizable(rel) ? knownBySize.get(st.size) : undefined;",
    "      if (bySha) {",
    "        let digest;",
    "        try {",
    '          digest = createHash("sha256").update(fs.readFileSync(full)).digest("hex");',
    "        } catch (err) {",
    '          if (err?.code !== "EACCES" && err?.code !== "EPERM") throw err;',
    "        }",
    "        const cid = digest ? bySha.get(digest) : undefined;",
    "        if (cid) {",
    "          cidEntries.push({ path: rel, cid, sha256: digest, size: st.size, mode: st.mode & 0o777 });",
    "          continue;",
    "        }",
    "      }",
    "      linkOrCopy(full, dst, st.mode);",
    "    }",
    "  }",
    "};",
    'walk(wsDir, "");',
    "if (cidEntries.length > 0) {",
    "  cidEntries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));",
    '  const mf = path.join(packDir, ".pol", "cid-files.json");',
    "  fs.mkdirSync(path.dirname(mf), { recursive: true });",
    "  fs.writeFileSync(mf, JSON.stringify({ v: 1, files: cidEntries }), { mode: 0o600 });",
    "}",
    "process.stdout.write(packDir);",
  ].join("\n");
}

export function buildVmExportWorkspaceCommand(): string {
  const scriptB64 = zlib.gzipSync(buildVmExportStageScript()).toString("base64");
  return `test -d /workspace && test -n "$(ls -A /workspace)" && bash -o pipefail -c 'script=$(printf %s ${scriptB64} | base64 -d | gzip -dc) && d=$(POL_XFER_WS=/workspace POL_XFER_TMP=/tmp node --input-type=module -e "$script") && clean() { find "$d" -type d -exec chmod u+w {} + 2>/dev/null || true; rm -rf "$d"; } && trap clean EXIT && if command -v zstd >/dev/null 2>&1; then COPYFILE_DISABLE=1 tar -cf - -C "$d" . | zstd -q -c; else COPYFILE_DISABLE=1 tar --zstd -cf - -C "$d" .; fi'`;
}

function buildVmTransferScript(): string {
  return [
    'import { execFileSync } from "node:child_process";',
    'import { createHash } from "node:crypto";',
    'import * as fs from "node:fs";',
    'import * as path from "node:path";',
    'import * as zlib from "node:zlib";',
    PORTABLE_SKIP_POLICY_JS,
    `const runTransfer = ${runPortableWorkspaceTransfer.toString()};`,
    "await runTransfer({",
    "  execFileSync, createHash, fs, path, zlib,",
    `  ...${JSON.stringify(transferLimits)},`,
    ...Object.entries(transferRules).map(([key, fn]) => `  ${key}: ${key === "skipFile" ? VM_SKIP_FILE_EXPR : fn.toString()},`),
    "  fetchFn: fetch,",
    '  workspaceDir: process.env.POL_XFER_WS || "/workspace",',
    '  tmpRoot: process.env.POL_XFER_TMP || "/tmp",',
    '  endpoint: JSON.parse(process.env.POL_XFER_JSON || "{}"),',
    "});",
  ].join("\n");
}

export function buildVmTransferCommand(endpoint: WorkspaceTransfer): string {
  const cleanSubdir = sanitizeTransferSubdir(endpoint.targetSubdir);
  const wsEnv = cleanSubdir ? `POL_XFER_WS=/workspace/${cleanSubdir}` : "POL_XFER_WS=/workspace";
  const json = JSON.stringify(endpoint);
  const scriptB64 = zlib.gzipSync(buildVmTransferScript()).toString("base64");
  return `script=$(printf %s ${shellQuote(scriptB64)} | base64 -d | gzip -dc) && ${wsEnv} POL_XFER_TMP=/tmp POL_XFER_JSON=${shellQuote(json)} node --input-type=module -e "$script"`;
}

export function parseVmTransferCommand(raw: string): WorkspaceTransfer | undefined {
  const match =
    /(?:^|&&\s*)POL_XFER_WS=\/workspace(?:\/([\w./-]+))? POL_XFER_TMP=\/tmp POL_XFER_JSON='((?:[^']|'"'"')*)' node --input-type=module -e /.exec(
      raw.trim(),
    );
  if (!match?.[2]) return undefined;
  try {
    const envSubdir = sanitizeTransferSubdir(match[1]);
    const parsed = asObject(JSON.parse(match[2].replaceAll(`'"'"'`, "'")));
    if (!parsed) return undefined;
    const mode = parsed.mode === "pull" || parsed.mode === "push" ? parsed.mode : undefined;
    const url = typeof parsed.url === "string" ? parsed.url : undefined;
    const token = typeof parsed.token === "string" ? parsed.token : undefined;
    const expectedSha256 = typeof parsed.expectedSha256 === "string" ? parsed.expectedSha256 : undefined;
    const jsonSubdir = typeof parsed.targetSubdir === "string" ? sanitizeTransferSubdir(parsed.targetSubdir) : undefined;
    const targetSubdir = envSubdir ?? jsonSubdir;
    const scope = { ...(targetSubdir ? { targetSubdir } : {}), ...(parsed.merge === true ? { merge: true } : {}) };
    if (parsed.mode === "disk" && typeof parsed.file === "string" && expectedSha256) {
      return {
        mode: "disk",
        file: parsed.file,
        expectedSha256,
        ...scope,
        ...(parsed.skipCidHydrate === true ? { skipCidHydrate: true } : {}),
      };
    }
    if (!mode || !url || !token) return undefined;
    return { mode, url, token, ...(expectedSha256 ? { expectedSha256 } : {}), ...scope };
  } catch {
    return undefined;
  }
}

export const AGENT_GATE_MOUNT_PATH = "pol-agent-gate/";
export const AGENT_GATE_METHODS = ["GET", "POST"] as const;

const MAX_TRANSFER_JSON_BYTES = 4 * 1024 * 1024;

interface WorkspaceTransferRequest {
  readonly jobId: string;
  readonly asker: string;
  readonly owner: string;
  readonly publicOnly?: boolean;
  readonly gateUrl?: string;
}

interface TransferTicketEntry {
  readonly tokenDigest: Buffer;
  readonly tokenLength: number;
  readonly mode: "pull" | "push";
  readonly jobId: string;
  readonly reader: string | undefined;
  readonly owner: string;
  readonly allowedPullCids: ReadonlySet<string>;
  archive?: Uint8Array;
  archiveFilePath?: string;
  archiveSize?: number;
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
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function transferErrorResponse(status: number, message: string, type = "invalid_request_error"): Response {
  return transferJsonResponse(status, { error: { message, type } });
}

function extractTransferBearer(header: string | null): string | undefined {
  if (!header) return undefined;
  return /^Bearer\s+(\S+)$/i.exec(header.trim())?.[1];
}

function normalizeTransferPath(reqUrl: string, rest?: string): string {
  if (rest !== undefined) return rest.replace(/^\/+|\/+$/g, "");
  const pathname = new URL(reqUrl).pathname;
  for (const prefix of ["/.well-known/pol-agent-gate/", "/pol-agent-gate/"]) {
    if (pathname.startsWith(prefix)) return pathname.slice(prefix.length).replace(/^\/+|\/+$/g, "");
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
  const declared = Number.parseInt(req.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new TransferHttpError(413, "binary payload exceeds workspace transfer limit");
  }
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new TransferHttpError(413, "binary payload exceeds workspace transfer limit");
  }
  return buf;
}

export interface WorkspaceTransferServerOptions {
  readonly storage?: Storage;
  readonly city?: string;
  readonly isCoordinator?: (did: string) => boolean;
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

  private issueTransfer(opts: WorkspaceTransferRequest, archive?: Uint8Array, allowedPullCids = new Set<string>()) {
    const token = `pgx_${randomBytes(32).toString("base64url")}`;
    const mode = archive ? "pull" : "push";
    const digest = archive ? { expectedSha256: sha256HexOf(archive) } : {};
    for (const cid of allowedPullCids) this.rememberOwnerCid(opts.owner, cid);
    const entry: TransferTicketEntry = {
      tokenDigest: createHash("sha256").update(token).digest(),
      tokenLength: token.length,
      mode,
      jobId: opts.jobId,
      reader: !opts.publicOnly && opts.asker === opts.owner ? opts.owner : undefined,
      owner: opts.owner,
      allowedPullCids,
      ...(archive ? { archive, ...digest } : {}),
    };
    const key = randomUUID();
    this.transfers.set(key, entry);
    const endpoint: SandboxTransferEndpoint = { mode, url: `${(opts.gateUrl ?? "").replace(/\/+$/, "")}/transfer`, token, ...digest };
    return { key, entry, endpoint };
  }

  issueFilePull(
    opts: WorkspaceTransferRequest & { readonly gateUrl: string },
    source: Uint8Array | { readonly filePath: string; readonly size: number; readonly sha256?: string },
  ) {
    if (source instanceof Uint8Array) {
      const { key, endpoint } = this.issueTransfer(opts, source);
      return { ...endpoint, release: () => this.transfers.delete(key) };
    }
    const token = `pgx_${randomBytes(32).toString("base64url")}`;
    const digest = source.sha256 ? { expectedSha256: source.sha256 } : {};
    const entry: TransferTicketEntry = {
      tokenDigest: createHash("sha256").update(token).digest(),
      tokenLength: token.length,
      mode: "pull",
      jobId: opts.jobId,
      reader: !opts.publicOnly && opts.asker === opts.owner ? opts.owner : undefined,
      owner: opts.owner,
      allowedPullCids: new Set(),
      archiveFilePath: source.filePath,
      archiveSize: source.size,
      ...digest,
    };
    const key = randomUUID();
    this.transfers.set(key, entry);
    const endpoint: SandboxTransferEndpoint = {
      mode: "pull",
      url: `${(opts.gateUrl ?? "").replace(/\/+$/, "")}/transfer`,
      token,
      ...digest,
    };
    return { ...endpoint, release: () => this.transfers.delete(key) };
  }

  issueWorkspacePull(opts: WorkspaceTransferRequest & { readonly archive: Uint8Array }) {
    const { key, entry, endpoint } = this.issueTransfer(opts, opts.archive, extractArchiveCidRefs(opts.archive));
    return {
      ...endpoint,
      forDisk: async (signal?: AbortSignal) => {
        signal?.throwIfAborted();
        if (this.transfers.get(key) !== entry) throw new Error("workspace transfer expired");
        if (!entry.allowedPullCids.size) return opts.archive;
        const tmpRoot = fs.mkdtempSync(join(tmpdir(), "pol-offline-"));
        const workspaceDir = join(tmpRoot, "workspace");
        try {
          await runPortableWorkspaceTransfer({
            ...transferLimits,
            ...transferTools,
            fetchFn: async () => {
              throw new Error("offline workspace restore cannot access the network");
            },
            localPull: { archive: opts.archive, readBlob: (cid, size) => this.readPullBlob(entry, cid, size) },
            ...(signal ? { signal } : {}),
            workspaceDir,
            tmpRoot,
            endpoint,
          });
          signal?.throwIfAborted();
          return packWorkspaceDirectory(workspaceDir, { ...transferTools, ...transferLimits }, TAR_ENV);
        } finally {
          fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
      },
    };
  }

  issueWorkspacePush(opts: WorkspaceTransferRequest & { readonly gateUrl: string }) {
    const { entry, endpoint } = this.issueTransfer(opts);
    return { ...endpoint, takeArchive: () => entry.archive };
  }

  private matchToken(token: string) {
    const digest = createHash("sha256").update(token).digest();
    let key: string | undefined;
    for (const [id, entry] of this.transfers) {
      if (timingSafeEqual(digest, entry.tokenDigest) && token.length === entry.tokenLength) key = id;
    }
    return key;
  }

  revokeToken(token: string): void {
    const key = this.matchToken(token);
    if (key) this.transfers.delete(key);
  }

  revokeJob(jobId: string): void {
    for (const [entryId, entry] of this.transfers) {
      if (entry.jobId === jobId) this.transfers.delete(entryId);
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
    const key = this.matchToken(candidate);
    return key ? this.transfers.get(key) : undefined;
  }

  private readPullBlob(entry: TransferTicketEntry, rawCid: string, expectedSize?: number): Uint8Array {
    if (!entry.allowedPullCids.has(rawCid)) {
      throw new TransferHttpError(403, "blob is not referenced by this checkpoint");
    }
    let cid: Cid;
    try {
      cid = Cid.parse(rawCid);
    } catch {
      throw new TransferHttpError(400, "invalid blob cid");
    }
    const storage = this.opts.storage;
    const blobOpts = {
      ...(this.opts.city ? { city: this.opts.city } : {}),
      ...(this.opts.isCoordinator ? { isCoordinator: this.opts.isCoordinator } : {}),
    };
    if (storage && blobAccess(storage, cid, entry.reader, blobOpts) === "denied") {
      throw new TransferHttpError(403, "blob belongs to another user's private record");
    }
    const size = storage && blobSize(storage.root, cid);
    if (size !== undefined && (size > MAX_WORKSPACE_TRANSFER_BYTES || (expectedSize !== undefined && size !== expectedSize)))
      throw new TransferHttpError(413, "invalid workspace blob size");
    const bytes = storage && readStoredBlob(storage, cid);
    if (!bytes) throw new TransferHttpError(404, "blob not found");
    return bytes;
  }

  private async handleTransfer(req: Request, subpath: string, entry: TransferTicketEntry): Promise<Response> {
    if (entry.mode === "pull") {
      if (req.method === "GET" && subpath === "transfer/archive") {
        if (entry.archiveFilePath) {
          const stat = fs.statSync(entry.archiveFilePath, { throwIfNoEntry: false });
          if (!stat?.isFile()) return transferErrorResponse(404, "workspace archive is unavailable", "not_found_error");
          const webStream = Readable.toWeb(fs.createReadStream(entry.archiveFilePath)) as ReadableStream<Uint8Array>;
          return new Response(webStream, {
            status: 200,
            headers: {
              "content-type": "application/octet-stream",
              "content-length": String(stat.size),
              "cache-control": "no-store",
              ...(entry.expectedSha256 ? { "x-pol-sha256": entry.expectedSha256 } : {}),
            },
          });
        }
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
        const bytes = this.readPullBlob(entry, rawCid);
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
      const out: Array<{ readonly path: string; readonly cid: string; readonly needUpload: boolean }> = [];
      for (const item of asArray(body.files) ?? []) {
        const rec = asObject(item);
        if (!rec || typeof rec.path !== "string" || typeof rec.sha256 !== "string") continue;
        const cleanPath = normalizeWorkspaceRelPath(rec.path, posix);
        const cid = rawCidFromSha256Hex(rec.sha256);
        const cidStr = cid.toString();
        const storage = this.opts.storage;
        const blobOpts = {
          ...(this.opts.city ? { city: this.opts.city } : {}),
          ...(this.opts.isCoordinator ? { isCoordinator: this.opts.isCoordinator } : {}),
        };
        const access = storage && blobAccess(storage, cid, entry.reader, blobOpts);
        const knownForOwner = entry.reader && this.ownerExternalizedCids.get(entry.reader)?.has(cidStr);
        const authorized = access === "public" || access === "personal" || (access === "unlinked" && knownForOwner);
        const alreadyHeld = !!(authorized && storage && blobSize(storage.root, cid) !== undefined);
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
          ? { cid: putStorageAgentBlob(this.opts.storage.root, bytes, Date.now()).toString(), size: bytes.byteLength }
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
        if (err instanceof TransferHttpError)
          return transferErrorResponse(
            err.status,
            err.message,
            err.status === 403 ? "permission_error" : err.status === 404 ? "not_found_error" : "invalid_request_error",
          );
        return transferErrorResponse(400, err instanceof Error ? err.message : "workspace transfer failed");
      }
    }
    return transferErrorResponse(404, "not found", "not_found_error");
  }
}
