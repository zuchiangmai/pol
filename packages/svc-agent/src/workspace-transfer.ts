import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  linkSync,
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
import { tmpdir } from "node:os";
import { dirname, join, type PlatformPath, posix } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import type { Storage } from "@pol/host";
import { asArray, asObject } from "@pol/svc-kit";
import { Cid, DRISL, decode, RAW, resolvePath, toHex } from "@pol/zu";
import { CACHE_DIRECTORY_SIGNATURE, MAX_CACHE_DIRECTORY_TAG_BYTES, shellQuote, shouldSkipPortableWorkspaceFile } from "rakazo-computer";
import { classifyRecordScope } from "./record-scope.ts";
import { isPrivateRecordType, type KeptBlobRef } from "./tools.ts";

const WORKSPACE_CID_MIN_BYTES = 65_536;
export const MAX_WORKSPACE_TRANSFER_BYTES = 104_857_600;
export const MAX_WORKSPACE_ARCHIVE_ENTRIES = 16_384;
const CID_MANIFEST_REL_PATH = ".pol/cid-files.json";
const ARCHIVE_EXCLUDED_DIRS = new Set([".pytest_cache", ".mypy_cache", ".ruff_cache"]);
const TAR_ENV = { ...process.env, COPYFILE_DISABLE: "1" };

function isExcludedWorkspaceArchivePath(rel: string, isDir: boolean): boolean {
  if (rel === ".pol/plugins.json" || rel.endsWith("/.pol/plugins.json")) return true;
  if (isDir && ARCHIVE_EXCLUDED_DIRS.has(posix.basename(rel))) return true;
  return shouldSkipPortableWorkspaceFile(rel, isDir);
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

function normalizeWorkspaceRelPath(rawPath: string): string {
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

function readHostBlobBytes(storage: Storage | undefined, cid: Cid): Uint8Array | undefined {
  if (!storage) return undefined;
  if (cid.codec === DRISL) return storage.block(cid);
  try {
    const file = join(storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
    return existsSync(file) ? new Uint8Array(readFileSync(file)) : undefined;
  } catch {
    return undefined;
  }
}

function inspectHostBlobAccess(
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
  if (!storage || !bytes) return { exists: false, authorizedByRecord: false, deniedByForeignRecord: false };
  let sawPublic = false;
  let sawReadable = false;
  let sawForeignRestricted = false;

  for (const holder of storage.blobHolders(cid)) {
    for (const ref of holder.referring(cid)) {
      const top = resolvePath(holder.atPath(ref.type, ref.key), storage.lookup).current[0];
      if (!top?.cid.equals(ref.cid) || top.header.body === null) continue;
      if (isPrivateRecordType(top.header.type)) {
        if (holder.did === asker || holder.did === owner) sawReadable = true;
        else sawForeignRestricted = true;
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
      if (classified.readers === "public") sawPublic = true;
      else if (classified.readers.has(asker) || classified.readers.has(owner)) sawReadable = true;
      else sawForeignRestricted = true;
    }
  }

  const authorizedByRecord = sawPublic || sawReadable;
  return { exists: true, authorizedByRecord, deniedByForeignRecord: !authorizedByRecord && sawForeignRestricted };
}

function writeFallbackHostBlob(storage: Storage, bytes: Uint8Array): KeptBlobRef {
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

interface ValidatedTarInfo {
  readonly cleanTar: Buffer;
  readonly manifestJson?: string;
  readonly hasTeamRoots: boolean;
}

const inspectTarArchive = (tarBytes: Uint8Array, maxBytes: number, posixPath: PlatformPath, maxEntries = 16_384): ValidatedTarInfo => {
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
      symlinkTargets.set(relPath, linkname);
    } else if (typeflag === "1") {
      if (symlinkTargets.has(relPath)) throw new Error(`tar hardlink "${rawPath}" overwrites symlink`);
      if (!linkname || linkname.startsWith("/")) throw new Error(`tar hardlink "${rawPath}" escapes workspace`);
      const targetRel = normRel(linkname);
      if (!regularFiles.has(targetRel)) throw new Error(`tar hardlink "${rawPath}" references missing file`);
      seenPaths.push(targetRel);
      regularFiles.add(relPath);
    } else if (typeflag === "0") {
      if (symlinkTargets.has(relPath)) throw new Error(`tar file "${rawPath}" overwrites symlink`);
      regularFiles.add(relPath);
      if (relPath === ".pol/cid-files.json") {
        manifestJson = Buffer.from(payload).toString("utf8");
      }
    } else {
      if (symlinkTargets.has(relPath)) throw new Error(`tar directory "${rawPath}" overwrites symlink`);
      regularFiles.delete(relPath);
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

  const cleanTar = Buffer.alloc(offset + 1024, 0);
  cleanTar.set(tarBytes.subarray(0, offset), 0);
  return { cleanTar, ...(manifestJson !== undefined ? { manifestJson } : {}), hasTeamRoots };
};

interface PortableTransferDeps {
  readonly execFileSync: typeof execFileSync;
  readonly createHash: typeof createHash;
  readonly fs: {
    readonly chmodSync: typeof chmodSync;
    readonly copyFileSync: typeof copyFileSync;
    readonly cpSync: typeof cpSync;
    readonly existsSync: typeof existsSync;
    readonly linkSync: typeof linkSync;
    readonly lstatSync: typeof lstatSync;
    readonly mkdirSync: typeof mkdirSync;
    readonly mkdtempSync: typeof mkdtempSync;
    readonly readdirSync: typeof readdirSync;
    readonly readFileSync: typeof readFileSync;
    readonly readlinkSync: typeof readlinkSync;
    readonly renameSync: typeof renameSync;
    readonly rmSync: typeof rmSync;
    readonly symlinkSync: typeof symlinkSync;
    readonly writeFileSync: typeof writeFileSync;
  };
  readonly path: {
    readonly dirname: typeof dirname;
    readonly join: typeof join;
    readonly posix: PlatformPath;
  };
  readonly zlib: {
    readonly zstdCompressSync: typeof zstdCompressSync;
    readonly zstdDecompressSync: typeof zstdDecompressSync;
  };
  readonly fetchFn: typeof fetch;
  readonly signal?: AbortSignal;
  readonly workspaceDir: string;
  readonly tmpRoot: string;
  readonly endpoint: WorkspaceTransfer;
  readonly maxBytes: number;
  readonly maxEntries: number;
  readonly minCidBytes: number;
  readonly cacheSig: string;
  readonly maxTagBytes: number;
  readonly validateTar: typeof inspectTarArchive;
  readonly skipFile?: (rel: string, isDir: boolean) => boolean;
}

const runPortableWorkspaceTransfer = async (deps: PortableTransferDeps): Promise<void> => {
  const { fs, path: p, zlib, endpoint, maxBytes, maxEntries, minCidBytes, cacheSig, maxTagBytes } = deps;
  const baseUrl = (endpoint.mode === "disk" ? "" : endpoint.url).replace(/\/+$/, "");
  const authHeaders = { authorization: `Bearer ${endpoint.mode === "disk" ? "" : endpoint.token}` };
  const tarEnv = { ...process.env, COPYFILE_DISABLE: "1" };
  const cidManifest = ".pol/cid-files.json";
  const sha256 = (buf: Uint8Array): string => deps.createHash("sha256").update(buf).digest("hex");
  const isExt = (rel: string): boolean => rel !== ".pi" && !rel.startsWith(".pi/") && rel !== ".pol" && !rel.startsWith(".pol/");
  const normRel = (raw: unknown): string => {
    const t = String(raw ?? "")
      .trim()
      .replace(/^(?:\.\/)+/, "")
      .replace(/\/+$/, "");
    if (!t || t === "." || t.includes("\u0000") || t.startsWith("/") || t.split("/").includes("..")) {
      throw new Error("invalid workspace relative path");
    }
    const n = p.posix.normalize(t);
    if (n === "." || n === ".." || n.startsWith("/") || n.startsWith("../") || n.includes("/../")) {
      throw new Error("escaped workspace path");
    }
    return n;
  };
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
  const writableDirs = (root: string): void => {
    if (!fs.existsSync(root)) return;
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      const full = p.join(root, ent.name);
      const st = fs.lstatSync(full, { throwIfNoEntry: false });
      if (st?.isDirectory()) {
        if ((st.mode & 0o700) !== 0o700) fs.chmodSync(full, (st.mode & 0o777) | 0o700);
        writableDirs(full);
      }
    }
  };

  if (endpoint.mode === "pull" || endpoint.mode === "disk") {
    const reqInit = deps.signal ? { method: "GET", headers: authHeaders, signal: deps.signal } : { method: "GET", headers: authHeaders };
    let archiveBytes: Uint8Array;
    let exp = endpoint.expectedSha256;
    if (endpoint.mode === "disk") {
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
    const { cleanTar } = deps.validateTar(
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
      writableDirs(stageDir);
      const mf = p.join(stageDir, ".pol", "cid-files.json");
      if (fs.existsSync(mf)) {
        let parsed: { files?: unknown[] } | undefined;
        try {
          parsed = JSON.parse(fs.readFileSync(mf, "utf8")) as { files?: unknown[] };
        } catch {
          parsed = undefined;
        }
        fs.rmSync(mf, { force: true });
        for (const rawItem of Array.isArray(parsed?.files) ? parsed.files : []) {
          if (!rawItem || typeof rawItem !== "object") continue;
          const item = rawItem as Record<string, unknown>;
          const cid = typeof item.cid === "string" ? item.cid.trim() : "";
          const itemSha = typeof item.sha256 === "string" ? item.sha256.trim().toLowerCase() : "";
          const size = typeof item.size === "number" && Number.isInteger(item.size) && item.size >= 0 ? item.size : -1;
          if (!cid || !/^[0-9a-f]{64}$/.test(itemSha) || size < 0 || size > maxBytes) continue;
          let rel: string;
          try {
            rel = normRel(item.path);
          } catch {
            continue;
          }
          if (!isExt(rel)) continue;
          if (endpoint.mode === "disk") throw new Error("workspace blob transfer requires a connection");
          const bRes = await deps.fetchFn(`${baseUrl}/blob/${encodeURIComponent(cid)}`, reqInit);
          if (bRes.status === 404 && !endpoint.merge) continue;
          if (!bRes.ok) throw new Error(`workspace blob pull failed (${bRes.status})`);
          const bBytes = new Uint8Array(await bRes.arrayBuffer());
          if (bBytes.byteLength > maxBytes || bBytes.byteLength !== size || sha256(bBytes) !== itemSha) {
            throw new Error(`workspace blob integrity check failed for ${rel}`);
          }
          const dest = p.join(stageDir, ...rel.split("/"));
          if (!dest.startsWith(`${stageDir}/`)) throw new Error("blob destination escapes workspace");
          noSymAnc(stageDir, rel);
          fs.mkdirSync(p.dirname(dest), { recursive: true });
          fs.rmSync(dest, { recursive: true, force: true });
          const mode = typeof item.mode === "number" && Number.isInteger(item.mode) ? item.mode & 0o777 : 0o644;
          fs.writeFileSync(dest, bBytes, { mode });
          fs.chmodSync(dest, mode);
        }
      }

      const rawSub = typeof endpoint.targetSubdir === "string" ? endpoint.targetSubdir.trim() : "";
      if (
        endpoint.targetSubdir !== undefined &&
        (rawSub.split("/").includes(".") || rawSub.includes("..") || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(rawSub))
      ) {
        throw new Error(`invalid transfer targetSubdir: ${rawSub}`);
      }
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
      for (const old of fs.readdirSync(targetDir)) fs.rmSync(p.join(targetDir, old), { recursive: true, force: true });
      for (const nxt of fs.readdirSync(stageDir)) {
        const src = p.join(stageDir, nxt);
        const dst = p.join(targetDir, nxt);
        try {
          fs.renameSync(src, dst);
        } catch {
          fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
        }
      }
    } finally {
      writableDirs(stageDir);
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
    return;
  }

  if (endpoint.mode !== "push") throw new Error("unknown transfer mode");
  if (!fs.existsSync(deps.workspaceDir) || fs.readdirSync(deps.workspaceDir).length === 0) {
    throw new Error("workspace is empty");
  }
  const exclBase = new Set([
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".cache",
    "node_modules",
    ".venv",
    ".next",
    ".turbo",
    ".npm",
    ".pnpm-store",
  ]);
  const defaultSkip = (rel: string, isDir: boolean): boolean => {
    if (rel === ".pol/plugins.json" || rel.endsWith("/.pol/plugins.json")) return true;
    if (isDir) {
      return (
        exclBase.has(p.posix.basename(rel)) || rel === "go/pkg/mod" || /(?:^|\/)(?:\.yarn\/cache|\.local\/share\/pnpm\/store)$/.test(rel)
      );
    }
    const base = p.posix.basename(rel);
    return base.endsWith(".log") || base === "core" || /^core\.\d+$/.test(base);
  };
  const skipArc = deps.skipFile ?? defaultSkip;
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
        if (rel === cidManifest) continue;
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
          if (st.size >= minCidBytes && isExt(rel)) {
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
    const tarBytes = deps.execFileSync("tar", ["-cf", "-", "-C", packDir, "."], {
      env: tarEnv,
      maxBuffer: maxBytes,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const tarZst = new Uint8Array(zlib.zstdCompressSync(tarBytes));
    if (tarZst.byteLength > maxBytes) throw new Error("compressed workspace archive exceeds transfer limit");
    const pushRes = await deps.fetchFn(`${baseUrl}/archive`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/octet-stream", "x-pol-sha256": sha256(tarZst) },
      body: tarZst,
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
    if (!pushRes.ok) throw new Error(`workspace archive upload failed (${pushRes.status})`);
  } finally {
    writableDirs(packDir);
    fs.rmSync(packDir, { recursive: true, force: true });
  }
};

const HOST_FS_DEPS: PortableTransferDeps["fs"] = {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  linkSync,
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
};

function decompressAndInspectTarZst(archiveBytes: Uint8Array): ValidatedTarInfo {
  if (archiveBytes.byteLength === 0 || archiveBytes.byteLength > MAX_WORKSPACE_TRANSFER_BYTES) {
    throw new Error("invalid workspace archive size");
  }
  return inspectTarArchive(
    zstdDecompressSync(archiveBytes, { maxOutputLength: MAX_WORKSPACE_TRANSFER_BYTES }),
    MAX_WORKSPACE_TRANSFER_BYTES,
    posix,
    MAX_WORKSPACE_ARCHIVE_ENTRIES,
  );
}

function ensureOwnerWritableDirs(rootDir: string): void {
  if (!existsSync(rootDir)) return;
  for (const ent of readdirSync(rootDir, { withFileTypes: true })) {
    const full = join(rootDir, ent.name);
    const st = lstatSync(full, { throwIfNoEntry: false });
    if (st?.isDirectory()) {
      if ((st.mode & 0o700) !== 0o700) chmodSync(full, (st.mode & 0o777) | 0o700);
      ensureOwnerWritableDirs(full);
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
  const files = asArray(asObject(parsed)?.files);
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
    if (!rawPath || !cid || !/^[0-9a-f]{64}$/.test(sha256) || size < 0 || size > MAX_WORKSPACE_TRANSFER_BYTES) continue;
    try {
      const path = normalizeWorkspaceRelPath(rawPath);
      if (!isExternalizableWorkspacePath(path)) continue;
      if (rawCidFromSha256Hex(sha256).toString() !== cid) continue;
      out.push({ path, cid, sha256, size, mode });
    } catch {}
  }
  return out;
}

function extractArchiveCidRefs(archiveBytes: Uint8Array): Set<string> {
  const cids = new Set<string>();
  try {
    const { manifestJson } = decompressAndInspectTarZst(archiveBytes);
    if (!manifestJson) return cids;
    for (const item of parseCidManifestJson(manifestJson)) cids.add(item.cid);
  } catch {
    return cids;
  }
  return cids;
}

export function scopeBotWorkspaceArchive(archiveBytes: Uint8Array, botSubdir: string): Uint8Array {
  const cleanBotSubdir = sanitizeTransferSubdir(botSubdir);
  if (!cleanBotSubdir) return archiveBytes;
  const { cleanTar, manifestJson, hasTeamRoots } = decompressAndInspectTarZst(archiveBytes);
  const cidItems = manifestJson ? parseCidManifestJson(manifestJson) : [];
  const isTeamArchive = hasTeamRoots || cidItems.some((item) => item.path.startsWith("bots/") || item.path.startsWith("shared/"));
  if (!isTeamArchive) return archiveBytes;

  const stageDir = mkdtempSync(join(tmpdir(), "pol-scope-"));
  try {
    execFileSync("tar", ["--no-same-owner", "-xf", "-", "-C", stageDir], {
      input: cleanTar,
      env: TAR_ENV,
      maxBuffer: MAX_WORKSPACE_TRANSFER_BYTES,
      stdio: ["pipe", "pipe", "pipe"],
    });
    ensureOwnerWritableDirs(stageDir);
    rmSync(join(stageDir, ...CID_MANIFEST_REL_PATH.split("/")), { force: true });
    let botDir = stageDir;
    for (const part of cleanBotSubdir.split("/")) {
      botDir = join(botDir, part);
      if (lstatSync(botDir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("workspace root traverses a symlink");
    }
    mkdirSync(botDir, { recursive: true });
    const prefix = `${cleanBotSubdir}/`;
    const scopedCids = cidItems
      .filter((item) => item.path.startsWith(prefix))
      .map((item) => ({ ...item, path: item.path.slice(prefix.length) }))
      .filter((item) => item.path.length > 0);
    if (scopedCids.length > 0) {
      const manifestDst = join(botDir, ...CID_MANIFEST_REL_PATH.split("/"));
      mkdirSync(dirname(manifestDst), { recursive: true });
      writeFileSync(manifestDst, JSON.stringify({ v: 1, files: scopedCids }), { mode: 0o600 });
    }
    const tarBytes = execFileSync("tar", ["-cf", "-", "-C", botDir, "."], {
      env: TAR_ENV,
      maxBuffer: MAX_WORKSPACE_TRANSFER_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const compressed = new Uint8Array(zstdCompressSync(tarBytes));
    if (compressed.byteLength > MAX_WORKSPACE_TRANSFER_BYTES) {
      throw new Error("compressed workspace archive exceeds transfer limit");
    }
    return compressed;
  } finally {
    ensureOwnerWritableDirs(stageDir);
    rmSync(stageDir, { recursive: true, force: true });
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
    execFileSync,
    createHash,
    fs: HOST_FS_DEPS,
    path: { dirname, join, posix },
    zlib: { zstdCompressSync, zstdDecompressSync },
    fetchFn,
    ...(signal ? { signal } : {}),
    workspaceDir,
    tmpRoot: tmpParentDir,
    endpoint,
    maxBytes: MAX_WORKSPACE_TRANSFER_BYTES,
    maxEntries: MAX_WORKSPACE_ARCHIVE_ENTRIES,
    minCidBytes: WORKSPACE_CID_MIN_BYTES,
    cacheSig: CACHE_DIRECTORY_SIGNATURE,
    maxTagBytes: MAX_CACHE_DIRECTORY_TAG_BYTES,
    validateTar: inspectTarArchive,
  });
}

export function executeWorkspacePush(
  workspaceDir: string,
  endpoint: SandboxTransferEndpoint,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  return runPortableWorkspaceTransfer({
    execFileSync,
    createHash,
    fs: HOST_FS_DEPS,
    path: { dirname, join, posix },
    zlib: { zstdCompressSync, zstdDecompressSync },
    fetchFn,
    ...(signal ? { signal } : {}),
    workspaceDir,
    tmpRoot: tmpdir(),
    endpoint,
    maxBytes: MAX_WORKSPACE_TRANSFER_BYTES,
    maxEntries: MAX_WORKSPACE_ARCHIVE_ENTRIES,
    minCidBytes: WORKSPACE_CID_MIN_BYTES,
    cacheSig: CACHE_DIRECTORY_SIGNATURE,
    maxTagBytes: MAX_CACHE_DIRECTORY_TAG_BYTES,
    validateTar: inspectTarArchive,
    skipFile: isExcludedWorkspaceArchivePath,
  });
}

function buildVmTransferScript(): string {
  return [
    'import { execFileSync } from "node:child_process";',
    'import { createHash } from "node:crypto";',
    'import * as fs from "node:fs";',
    'import { dirname, join, posix } from "node:path";',
    'import { zstdCompressSync, zstdDecompressSync } from "node:zlib";',
    `const validateTar = ${inspectTarArchive.toString()};`,
    `const runTransfer = ${runPortableWorkspaceTransfer.toString()};`,
    "await runTransfer({",
    "  execFileSync, createHash, fs, path: { dirname, join, posix }, zlib: { zstdCompressSync, zstdDecompressSync },",
    "  fetchFn: fetch,",
    '  workspaceDir: process.env.POL_XFER_WS || "/workspace",',
    '  tmpRoot: process.env.POL_XFER_TMP || "/tmp",',
    '  endpoint: JSON.parse(process.env.POL_XFER_JSON || "{}"),',
    `  maxBytes: ${MAX_WORKSPACE_TRANSFER_BYTES},`,
    `  maxEntries: ${MAX_WORKSPACE_ARCHIVE_ENTRIES},`,
    `  minCidBytes: ${WORKSPACE_CID_MIN_BYTES},`,
    `  cacheSig: ${JSON.stringify(CACHE_DIRECTORY_SIGNATURE)},`,
    `  maxTagBytes: ${MAX_CACHE_DIRECTORY_TAG_BYTES},`,
    "  validateTar,",
    "});",
  ].join("\n");
}

export function buildVmTransferCommand(endpoint: WorkspaceTransfer): string {
  const cleanSubdir = sanitizeTransferSubdir(endpoint.targetSubdir);
  const wsEnv = cleanSubdir ? `POL_XFER_WS=/workspace/${cleanSubdir}` : "POL_XFER_WS=/workspace";
  const json = JSON.stringify(endpoint);
  const scriptB64 = Buffer.from(buildVmTransferScript(), "utf8").toString("base64");
  return `${wsEnv} POL_XFER_TMP=/tmp POL_XFER_JSON=${shellQuote(json)} node --input-type=module -e "$(printf %s ${shellQuote(scriptB64)} | base64 -d)"`;
}

export function parseVmTransferCommand(raw: string): WorkspaceTransfer | undefined {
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
    const scope = { ...(targetSubdir ? { targetSubdir } : {}), ...(parsed.merge === true ? { merge: true } : {}) };
    if (parsed.mode === "disk" && typeof parsed.file === "string" && expectedSha256) {
      return { mode: "disk", file: parsed.file, expectedSha256, ...scope };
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
    return { mode: "pull", url: `${opts.gateUrl.replace(/\/+$/, "")}/transfer`, token, expectedSha256 };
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
    const candidateDigest = createHash("sha256").update(candidate).digest();
    let matched: TransferTicketEntry | undefined;
    for (const entry of this.transfers.values()) {
      if (timingSafeEqual(candidateDigest, entry.tokenDigest) && candidate.length === entry.tokenLength) {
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
        if (!bytes) return transferErrorResponse(404, "blob not found", "not_found_error");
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
