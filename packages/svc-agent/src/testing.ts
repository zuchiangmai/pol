import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { asArray, asObject } from "@pol/svc-kit";
import { BOT_SKILL_DIR, CLEAR_BOT_SKILLS } from "./bot-skills.ts";
import { buildPolPiBridgeSource } from "./gate.ts";
import { type ExeDevSandboxOptions, exeDevSandbox, type SandboxBackend } from "./sandbox.ts";
import { executeWorkspacePull, executeWorkspacePush, parseVmTransferCommand } from "./workspace-transfer.ts";

export const GATE_URL = "https://polis.exe.xyz/.well-known/pol-agent-gate";

export interface GateLike {
  handle(req: Request): Promise<Response>;
}

export interface FakePiRun {
  readonly vm: string;
  readonly prompt: string;
  readonly env: Readonly<Record<string, string>>;
  readonly tools: readonly string[];
}

interface ChatMessage {
  readonly role: string;
  readonly content: string;
  readonly tool_calls?: readonly ToolCall[];
  readonly tool_call_id?: string;
}

interface ToolCall {
  readonly id: string;
  readonly type: "function";
  readonly function: { readonly name: string; readonly arguments: string };
}

interface ToolSpec {
  readonly type: "function";
  readonly function: { readonly name: string; readonly description: string; readonly parameters: unknown };
}

export async function createPiToolResultHook(dir: string) {
  const bridge = join(dir, "bridge.mjs");
  writeFileSync(bridge, buildPolPiBridgeSource());
  const plugin = await import(pathToFileURL(bridge).href);
  type Hook = (event: unknown, ctx: { cwd: string }) => Promise<{ content: { text: string }[] } | undefined>;
  const hooks = new Map<string, Hook>();
  plugin.default({ registerTool() {}, on: (key: string, hook: Hook) => hooks.set(key, hook) });
  const handle = hooks.get("tool_result");
  if (!handle) throw new Error("missing tool_result handler");
  return handle;
}

const PI_BUILTIN_TOOLS: readonly ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "read",
      description: "Read a file.",
      parameters: { type: "object", required: ["path"], properties: { path: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "write",
      description: "Write a file.",
      parameters: { type: "object", required: ["path", "content"], properties: { path: { type: "string" }, content: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "edit",
      description: "Replace text in a file.",
      parameters: {
        type: "object",
        required: ["path", "oldText", "newText"],
        properties: { path: { type: "string" }, oldText: { type: "string" }, newText: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "bash",
      description: "Run a shell command.",
      parameters: { type: "object", required: ["command"], properties: { command: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "ls",
      description: "List a directory.",
      parameters: { type: "object", properties: { path: { type: "string" } } },
    },
  },
];

const PI_COMMAND = "exec pi --mode json";

const ENSURE_WORKSPACE_SH =
  "if [ ! -d /workspace ]; then (mkdir -p /workspace 2>/dev/null || (sudo -n mkdir -p /workspace && sudo -n chown $(id -u):$(id -g) /workspace)); fi";

const EXPORT_WORKSPACE_SH =
  "test -d /workspace && test -n \"$(ls -A /workspace)\" && bash -o pipefail -c 'if command -v zstd >/dev/null 2>&1; then tar -cf - -C /workspace . | zstd -q -c | base64; else tar --zstd -cf - -C /workspace . | base64; fi'";

const STAGE_ENSURE_PREFIX = `${ENSURE_WORKSPACE_SH} && `;
const STAGE_SETUP_MID = " && umask 077 && set -C && ";
const VERIFY_PREFIX = "digest=$(if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi < ";
const VERIFY_MID = [') && test "$', '{digest%% *}" = "'].join("");

function invokesPi(code: string, env: Readonly<Record<string, string>>): boolean {
  return code.includes(PI_COMMAND) || (Boolean(env.POL_BRIEF) && code.includes("exec pi --provider pol-gate"));
}

function parseShellQuoted(src: string, start: number): { readonly value: string; readonly end: number } {
  let pos = start;
  let value = "";
  while (src[pos] === "'") {
    const close = src.indexOf("'", pos + 1);
    if (close < 0) throw new Error("unterminated shell quote");
    value += src.slice(pos + 1, close);
    pos = close + 1;
    if (src.startsWith(`"'"`, pos)) {
      value += "'";
      pos += 3;
      continue;
    }
    break;
  }
  return { value, end: pos };
}

function parseRemoteCommand(inner: string): {
  readonly env: Record<string, string>;
  readonly cwd: string | undefined;
  readonly bin: string | undefined;
  readonly code: string;
} {
  const env: Record<string, string> = {};
  let pos = 0;
  while (inner.startsWith("export ", pos)) {
    const m = /^export ([A-Za-z_][A-Za-z0-9_]*)=/.exec(inner.slice(pos));
    if (!m?.[1]) break;
    const parsed = parseShellQuoted(inner, pos + m[0].length);
    env[m[1]] = parsed.value;
    pos = parsed.end;
    if (inner.startsWith("; ", pos)) pos += 2;
  }
  let cwd: string | undefined;
  const cdPrefix = `${ENSURE_WORKSPACE_SH} && cd `;
  if (inner.startsWith(cdPrefix, pos)) {
    const parsedCwd = parseShellQuoted(inner, pos + cdPrefix.length);
    cwd = parsedCwd.value;
    pos = parsedCwd.end;
    if (inner.startsWith(" && ", pos)) pos += 4;
  }
  const rest = inner.slice(pos);
  const full = /^printf %s '([A-Za-z0-9+/=]*)' \| base64 -d > \S+ && (?:\{ )?(node|python3|sh) /.exec(rest);
  if (full) {
    return { env, cwd, bin: full[2], code: Buffer.from(full[1] ?? "", "base64").toString("utf8") };
  }
  const script = /printf %s '([A-Za-z0-9+/=]*)' \| base64 -d/.exec(rest);
  return { env, cwd, bin: undefined, code: script?.[1] ? Buffer.from(script[1], "base64").toString("utf8") : "" };
}

interface VmDirs {
  readonly workspace: string;
  readonly tmp: string;
}

interface FastSshReply {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

function resolveVmTarget(dirs: VmDirs, remotePath: string): string | undefined {
  if (remotePath === "/workspace") return dirs.workspace;
  if (remotePath.startsWith("/workspace/")) {
    const rel = posix.normalize(remotePath.slice("/workspace/".length));
    if (!rel || rel === "." || rel === ".." || rel.startsWith("../")) return undefined;
    const full = join(dirs.workspace, rel);
    return full.startsWith(`${dirs.workspace}/`) ? full : undefined;
  }
  if (remotePath.startsWith("/tmp/pol-ckpt.tar.zst.")) {
    const name = remotePath.slice("/tmp/".length);
    if (!name || name.includes("/") || name === "..") return undefined;
    return join(dirs.tmp, name);
  }
  return undefined;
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

function packTarDirectory(rootDir: string): Buffer {
  const chunks: Buffer[] = [];
  const walk = (absDir: string, relPrefix: string): void => {
    const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(absDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const stat = lstatSync(full);
      const mtimeSec = Math.floor(stat.mtimeMs / 1000);
      if (stat.isDirectory()) {
        appendTarEntry(chunks, `./${rel}/`, stat.mode || 0o755, mtimeSec, "5");
        walk(full, rel);
      } else if (stat.isSymbolicLink()) {
        appendTarEntry(chunks, `./${rel}`, 0o777, mtimeSec, "2", undefined, readlinkSync(full));
      } else if (stat.isFile()) {
        appendTarEntry(chunks, `./${rel}`, stat.mode || 0o644, mtimeSec, "0", readFileSync(full));
      }
    }
  };
  walk(rootDir, "");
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

function parseTarArchive(tarBytes: Uint8Array): ParsedTarEntry[] {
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
      const normalized = posix.normalize(stripped);
      if (normalized.startsWith("/") || normalized === ".." || normalized.startsWith("../")) {
        throw new Error(`tar entry "${rawPath}" escapes workspace`);
      }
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
      throw new Error(`tar entry "${relPath}" traverses symlinked directory`);
    }
  }
}

function extractTarEntries(destDir: string, entries: readonly ParsedTarEntry[]): void {
  for (const entry of entries) {
    const full = join(destDir, entry.relPath);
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

function parseVerifyClause(src: string): { readonly path: string; readonly expectedHex: string; readonly end: number } | undefined {
  if (!src.startsWith(VERIFY_PREFIX)) return undefined;
  const pathQuoted = parseShellQuoted(src, VERIFY_PREFIX.length);
  if (!src.startsWith(VERIFY_MID, pathQuoted.end)) return undefined;
  const hexStart = pathQuoted.end + VERIFY_MID.length;
  const hex = src.slice(hexStart, hexStart + 64);
  if (!/^[0-9a-f]{64}$/.test(hex) || src[hexStart + 64] !== '"') return undefined;
  return { path: pathQuoted.value, expectedHex: hex, end: hexStart + 65 };
}

function parseStageCommitClause(
  dirs: VmDirs,
  src: string,
): { readonly stageLocal: string; readonly destLocal: string; readonly expectedHex: string; readonly end: number } | undefined {
  const verify = parseVerifyClause(src);
  if (!verify) return undefined;
  const dirCheckPrefix = " && test ! -d ";
  if (!src.startsWith(dirCheckPrefix, verify.end)) return undefined;
  const dest1 = parseShellQuoted(src, verify.end + dirCheckPrefix.length);
  const mvPrefix = " && mv -f ";
  if (!src.startsWith(mvPrefix, dest1.end)) return undefined;
  const temp = parseShellQuoted(src, dest1.end + mvPrefix.length);
  if (src[temp.end] !== " ") return undefined;
  const dest2 = parseShellQuoted(src, temp.end + 1);
  if (temp.value !== verify.path || dest1.value !== dest2.value) return undefined;
  const stageLocal = resolveVmTarget(dirs, verify.path);
  const destLocal = resolveVmTarget(dirs, dest1.value);
  if (!stageLocal || !destLocal) return undefined;
  return { stageLocal, destLocal, expectedHex: verify.expectedHex, end: dest2.end };
}

function commitStagedFile(stageLocal: string, destLocal: string, expectedHex: string): FastSshReply {
  if (!existsSync(stageLocal)) return { stdout: "", stderr: "missing staged file", exitCode: 1 };
  const actualHex = createHash("sha256").update(readFileSync(stageLocal)).digest("hex");
  if (actualHex !== expectedHex) return { stdout: "", stderr: "digest mismatch", exitCode: 1 };
  if (lstatSync(destLocal, { throwIfNoEntry: false })?.isDirectory()) {
    return { stdout: "", stderr: "destination is a directory", exitCode: 1 };
  }
  renameSync(stageLocal, destLocal);
  return { stdout: "", stderr: "", exitCode: 0 };
}

function runStageCommit(dirs: VmDirs, src: string): FastSshReply | undefined {
  const parsed = parseStageCommitClause(dirs, src);
  if (!parsed || parsed.end !== src.length) return undefined;
  return commitStagedFile(parsed.stageLocal, parsed.destLocal, parsed.expectedHex);
}

function tryFastSsh(raw: string, dirs: VmDirs): FastSshReply | undefined {
  if (raw === ENSURE_WORKSPACE_SH) {
    mkdirSync(dirs.workspace, { recursive: true });
    return { stdout: "", stderr: "", exitCode: 0 };
  }

  if (raw === EXPORT_WORKSPACE_SH) {
    if (!existsSync(dirs.workspace) || readdirSync(dirs.workspace).length === 0) {
      return { stdout: "", stderr: "", exitCode: 1 };
    }
    const archive = zstdCompressSync(packTarDirectory(dirs.workspace));
    return { stdout: `${Buffer.from(archive).toString("base64")}\n`, stderr: "", exitCode: 0 };
  }

  if (raw.startsWith(STAGE_ENSURE_PREFIX)) {
    let pos = STAGE_ENSURE_PREFIX.length;
    const noSymlinkLocals: string[] = [];
    while (raw.startsWith("test ! -L '", pos)) {
      const q = parseShellQuoted(raw, pos + 10);
      const local = resolveVmTarget(dirs, q.value);
      if (!local) return undefined;
      noSymlinkLocals.push(local);
      pos = q.end;
      if (raw.startsWith(" && ", pos)) pos += 4;
      else break;
    }
    const clearLocals: string[] = [];
    if (raw.startsWith("rm -rf -- '", pos)) {
      pos += 10;
      while (raw[pos] === "'") {
        const q = parseShellQuoted(raw, pos);
        const local = resolveVmTarget(dirs, q.value);
        if (!local) return undefined;
        clearLocals.push(local);
        pos = q.end;
        if (raw[pos] === " " && raw[pos + 1] === "'") pos += 1;
        else break;
      }
      if (pos === raw.length) {
        mkdirSync(dirs.workspace, { recursive: true });
        for (const anc of noSymlinkLocals) {
          if (lstatSync(anc, { throwIfNoEntry: false })?.isSymbolicLink()) {
            return { stdout: "", stderr: "", exitCode: 1 };
          }
        }
        for (const target of clearLocals) rmSync(target, { recursive: true, force: true });
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      if (!raw.startsWith(" && ", pos)) return undefined;
      pos += 4;
    } else if (noSymlinkLocals.length > 0) {
      return undefined;
    }

    if (!raw.startsWith("mkdir -p '", pos)) return undefined;
    pos += 9;
    const mkdirLocals: string[] = [];
    while (raw[pos] === "'") {
      const q = parseShellQuoted(raw, pos);
      const dirLocal = resolveVmTarget(dirs, q.value);
      if (!dirLocal) return undefined;
      mkdirLocals.push(dirLocal);
      pos = q.end;
      if (raw[pos] === " " && raw[pos + 1] === "'") pos += 1;
      else break;
    }
    if (!raw.startsWith(STAGE_SETUP_MID, pos)) return undefined;
    const rest = raw.slice(pos + STAGE_SETUP_MID.length);
    if (rest.startsWith(": > '")) {
      if (mkdirLocals.length !== 1 || clearLocals.length > 0) return undefined;
      const stageQuoted = parseShellQuoted(rest, 4);
      if (stageQuoted.end !== rest.length) return undefined;
      const stageLocal = resolveVmTarget(dirs, stageQuoted.value);
      if (!stageLocal) return undefined;
      mkdirSync(dirs.workspace, { recursive: true });
      for (const dirLocal of mkdirLocals) mkdirSync(dirLocal, { recursive: true });
      try {
        writeFileSync(stageLocal, new Uint8Array(), { mode: 0o600, flag: "wx" });
        return { stdout: "", stderr: "", exitCode: 0 };
      } catch (err) {
        return { stdout: "", stderr: err instanceof Error ? err.message : String(err), exitCode: 1 };
      }
    }
    if (rest.startsWith("printf %s '")) {
      type BatchWriteStep = {
        readonly b64: string;
        readonly gzipped: boolean;
        readonly stageLocal: string;
        readonly destLocal: string;
        readonly expectedHex: string;
      };
      const steps: BatchWriteStep[] = [];
      let stepPos = 0;
      while (stepPos < rest.length) {
        if (!rest.startsWith("printf %s '", stepPos)) return undefined;
        const chunkQuoted = parseShellQuoted(rest, stepPos + 10);
        const rawPipe = " | base64 -d > ";
        const gzPipe = " | base64 -d | gzip -dc > ";
        let gzipped = false;
        let stageStart = -1;
        if (rest.startsWith(rawPipe, chunkQuoted.end)) {
          stageStart = chunkQuoted.end + rawPipe.length;
        } else if (rest.startsWith(gzPipe, chunkQuoted.end)) {
          gzipped = true;
          stageStart = chunkQuoted.end + gzPipe.length;
        } else {
          return undefined;
        }
        const stageQuoted = parseShellQuoted(rest, stageStart);
        if (!rest.startsWith(" && ", stageQuoted.end)) return undefined;
        const stageLocal = resolveVmTarget(dirs, stageQuoted.value);
        if (!stageLocal) return undefined;
        const commitStart = stageQuoted.end + 4;
        const commit = parseStageCommitClause(dirs, rest.slice(commitStart));
        if (!commit || commit.stageLocal !== stageLocal) return undefined;
        steps.push({
          b64: chunkQuoted.value,
          gzipped,
          stageLocal,
          destLocal: commit.destLocal,
          expectedHex: commit.expectedHex,
        });
        const nextPos = commitStart + commit.end;
        if (nextPos === rest.length) {
          stepPos = nextPos;
          break;
        }
        if (!rest.startsWith(" && ", nextPos)) return undefined;
        stepPos = nextPos + 4;
      }
      if (steps.length === 0) return undefined;
      mkdirSync(dirs.workspace, { recursive: true });
      for (const anc of noSymlinkLocals) {
        if (lstatSync(anc, { throwIfNoEntry: false })?.isSymbolicLink()) {
          return { stdout: "", stderr: "", exitCode: 1 };
        }
      }
      for (const target of clearLocals) rmSync(target, { recursive: true, force: true });
      for (const dirLocal of mkdirLocals) mkdirSync(dirLocal, { recursive: true });
      for (const step of steps) {
        try {
          const decoded = Buffer.from(step.b64, "base64");
          const bytes = step.gzipped ? gunzipSync(decoded) : decoded;
          writeFileSync(step.stageLocal, bytes, { mode: 0o600, flag: "wx" });
        } catch (err) {
          return { stdout: "", stderr: err instanceof Error ? err.message : String(err), exitCode: 1 };
        }
        const committed = commitStagedFile(step.stageLocal, step.destLocal, step.expectedHex);
        if (committed.exitCode !== 0) return committed;
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    return undefined;
  }

  if (raw.startsWith("printf %s '")) {
    const partQuoted = parseShellQuoted(raw, 10);
    const ddMid = " | base64 -d | dd of=";
    if (raw.startsWith(ddMid, partQuoted.end)) {
      const destQuoted = parseShellQuoted(raw, partQuoted.end + ddMid.length);
      const tail = /^ bs=(\d+) seek=(\d+) conv=notrunc 2>\/dev\/null$/.exec(raw.slice(destQuoted.end));
      if (!tail) return undefined;
      const destLocal = resolveVmTarget(dirs, destQuoted.value);
      if (!destLocal) return undefined;
      const width = Number.parseInt(tail[1] ?? "0", 10);
      const index = Number.parseInt(tail[2] ?? "0", 10);
      const bytes = Buffer.from(partQuoted.value, "base64");
      mkdirSync(dirname(destLocal), { recursive: true });
      const fd = openSync(destLocal, existsSync(destLocal) ? "r+" : "w", 0o600);
      try {
        writeSync(fd, bytes, 0, bytes.length, width * index);
      } finally {
        closeSync(fd);
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    }
  }

  const importInit = /^umask 077 && set -C && : > (\/tmp\/pol-ckpt\.tar\.zst\.[0-9a-f-]+)$/.exec(raw);
  if (importInit?.[1]) {
    const archiveLocal = resolveVmTarget(dirs, importInit[1]);
    if (!archiveLocal) return undefined;
    mkdirSync(dirname(archiveLocal), { recursive: true });
    try {
      writeFileSync(archiveLocal, new Uint8Array(), { mode: 0o600, flag: "wx" });
      return { stdout: "", stderr: "", exitCode: 0 };
    } catch (err) {
      return { stdout: "", stderr: err instanceof Error ? err.message : String(err), exitCode: 1 };
    }
  }

  if (raw.startsWith(VERIFY_PREFIX)) {
    const stageCommit = runStageCommit(dirs, raw);
    if (stageCommit) return stageCommit;
    const verify = parseVerifyClause(raw);
    if (verify) {
      const archivePath = verify.path;
      const expectedImportSuffix = ` && ${ENSURE_WORKSPACE_SH} && bash -o pipefail -c 'if command -v zstd >/dev/null 2>&1; then zstd -q -dc ${archivePath} | tar -tf - >/dev/null; else tar --zstd -tf ${archivePath} >/dev/null; fi' && find /workspace -mindepth 1 -maxdepth 1 -exec rm -rf {} + && bash -o pipefail -c 'if command -v zstd >/dev/null 2>&1; then zstd -q -dc ${archivePath} | tar -xf - -C /workspace; else tar --zstd -xf ${archivePath} -C /workspace; fi' && rm -f ${archivePath}`;
      if (raw.slice(verify.end) === expectedImportSuffix) {
        const archiveLocal = resolveVmTarget(dirs, archivePath);
        if (!archiveLocal) return undefined;
        if (!existsSync(archiveLocal)) return { stdout: "", stderr: "missing archive", exitCode: 1 };
        const archiveBytes = readFileSync(archiveLocal);
        const actualHex = createHash("sha256").update(archiveBytes).digest("hex");
        if (actualHex !== verify.expectedHex) return { stdout: "", stderr: "archive digest mismatch", exitCode: 1 };
        mkdirSync(dirs.tmp, { recursive: true });
        const stageDir = mkdtempSync(join(dirs.tmp, "restore-"));
        try {
          const parsedEntries = parseTarArchive(zstdDecompressSync(archiveBytes));
          extractTarEntries(stageDir, parsedEntries);
          rmSync(dirs.workspace, { recursive: true, force: true });
          renameSync(stageDir, dirs.workspace);
        } catch (err) {
          rmSync(stageDir, { recursive: true, force: true });
          return { stdout: "", stderr: err instanceof Error ? err.message : String(err), exitCode: 1 };
        }
        rmSync(archiveLocal, { force: true });
        return { stdout: "", stderr: "", exitCode: 0 };
      }
    }
  }

  if (raw.startsWith("rm -f '")) {
    let pos = 6;
    const targets: string[] = [];
    while (raw[pos] === "'") {
      const targetQuoted = parseShellQuoted(raw, pos);
      const targetLocal = resolveVmTarget(dirs, targetQuoted.value);
      if (!targetLocal) return undefined;
      targets.push(targetLocal);
      pos = targetQuoted.end;
      if (raw[pos] === " " && raw[pos + 1] === "'") pos += 1;
      else break;
    }
    if (pos === raw.length) {
      for (const targetLocal of targets) rmSync(targetLocal, { force: true });
      return { stdout: "", stderr: "", exitCode: 0 };
    }
  }
  const rmCkpt = /^rm -f (\/tmp\/pol-ckpt\.tar\.zst\.[0-9a-f-]+)$/.exec(raw);
  if (rmCkpt?.[1]) {
    const targetLocal = resolveVmTarget(dirs, rmCkpt[1]);
    if (targetLocal) {
      rmSync(targetLocal, { force: true });
      return { stdout: "", stderr: "", exitCode: 0 };
    }
  }

  return undefined;
}

function bridgeSession(workspace: string, env: Readonly<Record<string, string>>, gate: GateLike) {
  const source = readFileSync(join(workspace, ".pol", "pol-bridge.mjs"), "utf8").replace(
    "export default function polBridge(pi)",
    "return function polBridge(pi)",
  );
  const factory = new Function("process", "fetch", source);
  const register = factory({ env }, (url: string, init: RequestInit) => gate.handle(new Request(url, init)));
  const out: ToolSpec[] = [];
  const queue: Record<"steer" | "followUp", string[]> = { steer: [], followUp: [] };
  const handlers = new Map<string, Array<(event: unknown) => Promise<void>>>();
  register({
    registerTool(tool: { name: string; description: string; parameters: unknown }) {
      out.push({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } });
    },
    on(name: string, handler: (event: unknown) => Promise<void>) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    sendUserMessage(text: string, opts: { deliverAs: "steer" | "followUp" }) {
      queue[opts.deliverAs].push(text);
    },
  });
  const fire = async (name: string, event: unknown) => {
    for (const handler of handlers.get(name) ?? []) {
      await handler(event);
    }
  };
  return {
    tools: out,
    fire,
    async nextInput(hasCalls: boolean) {
      await fire("turn_end", { message: { stopReason: hasCalls ? "toolUse" : "stop" } });
      return queue.steer.shift() ?? (hasCalls ? undefined : queue.followUp.shift());
    },
  };
}

function parseSse(raw: string): { readonly text: string; readonly calls: ToolCall[]; readonly error?: string } {
  let text = "";
  const calls: ToolCall[] = [];
  let error: string | undefined;
  for (const frame of raw.split("\n\n")) {
    const line = frame.trim();
    if (!line.startsWith("data: ")) continue;
    const payload = line.slice(6);
    if (payload === "[DONE]") break;
    const obj = asObject(JSON.parse(payload));
    const errObj = asObject(obj?.error);
    if (errObj && typeof errObj.message === "string") {
      error = errObj.message;
      continue;
    }
    const delta = asObject(asObject(asArray(obj?.choices)?.[0])?.delta);
    if (typeof delta?.content === "string") text += delta.content;
    for (const raw of asArray(delta?.tool_calls) ?? []) {
      const tc = asObject(raw);
      const fn = asObject(tc?.function);
      if (typeof tc?.id === "string" && typeof fn?.name === "string") {
        calls.push({
          id: tc.id,
          type: "function",
          function: { name: fn.name, arguments: typeof fn.arguments === "string" ? fn.arguments : "{}" },
        });
      }
    }
  }
  return { text, calls, ...(error !== undefined ? { error } : {}) };
}

function workspacePath(workspace: string, raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") throw new Error("path is required");
  const clean = raw.trim();
  const rel = clean.startsWith("/workspace") ? posix.relative("/workspace", clean) : clean;
  const full = join(workspace, rel);
  if (full !== workspace && !full.startsWith(`${workspace}/`)) throw new Error(`path ${clean} escapes /workspace`);
  return full;
}

function runBuiltin(name: string, args: Record<string, unknown>, workspace: string, pathEnv: string): string {
  if (name === "read") return readFileSync(workspacePath(workspace, args.path), "utf8");
  if (name === "write") {
    const full = workspacePath(workspace, args.path);
    const content = typeof args.content === "string" ? args.content : "";
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
    return `Successfully wrote ${Buffer.byteLength(content, "utf8")} bytes to ${String(args.path)}`;
  }
  if (name === "edit") {
    const full = workspacePath(workspace, args.path);
    const before = readFileSync(full, "utf8");
    const oldText = typeof args.oldText === "string" ? args.oldText : "";
    if (!oldText || !before.includes(oldText)) throw new Error(`Could not find the text in ${String(args.path)}`);
    writeFileSync(
      full,
      before.replace(oldText, () => (typeof args.newText === "string" ? args.newText : "")),
      "utf8",
    );
    return `Successfully replaced text in ${String(args.path)}`;
  }
  if (name === "ls") {
    const full = args.path === undefined ? workspace : workspacePath(workspace, args.path);
    return readdirSync(full).sort().join("\n");
  }
  const proc = spawnSync("sh", ["-c", typeof args.command === "string" ? args.command : ""], {
    cwd: workspace,
    env: { PATH: pathEnv, HOME: workspace },
    encoding: "utf8",
    timeout: 15_000,
  });
  const output = `${proc.stdout ?? ""}${proc.stderr ?? ""}`;
  if (proc.status !== 0) throw new Error(`${output}\nCommand exited with code ${proc.status ?? 1}`);
  return output;
}

async function runFakePi(
  gate: GateLike,
  env: Readonly<Record<string, string>>,
  workspace: string,
  pathEnv: string,
  runs: FakePiRun[],
  vm: string,
  code: string,
): Promise<{ readonly stdout: string; readonly exitCode: number }> {
  const gateUrl = (env.POL_GATE_URL ?? GATE_URL).replace(/\/+$/, "");
  const auth = { authorization: `Bearer ${env.POL_GATE_TOKEN ?? ""}`, "content-type": "application/json" };
  const system = env.POL_BRIEF ? "Analyze the supplied brief independently." : readFileSync(join(workspace, ".pol", "SYSTEM.md"), "utf8");
  const sessionFile = join(workspace, ".pi", "session.jsonl");
  const persist = !code.includes("--no-session");
  const history: ChatMessage[] =
    persist && existsSync(sessionFile)
      ? readFileSync(sessionFile, "utf8")
          .split("\n")
          .filter((l) => l.trim() !== "")
          .map((l) => JSON.parse(l) as ChatMessage)
      : [];
  const prompt = env.POL_BRIEF ? "Brief: " + env.POL_BRIEF : (env.POL_PROMPT ?? "");
  const fresh: ChatMessage[] = [{ role: "user", content: prompt }];
  const bridge = bridgeSession(workspace, env, gate);
  const bridgeNames = new Set(bridge.tools.map((t) => t.function.name));
  const tools = code.includes("--no-tools") ? [] : [...PI_BUILTIN_TOOLS, ...bridge.tools];
  runs.push({ vm, prompt, env, tools: tools.map((t) => t.function.name) });
  const lines: string[] = [];
  const emit = (ev: Record<string, unknown>): void => {
    lines.push(JSON.stringify(ev));
  };
  let failed: string | undefined;

  for (let step = 0; step < 100; step++) {
    const res = await gate.handle(
      new Request(`${gateUrl}/v1/chat/completions`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          model: "pol-routed",
          stream: true,
          messages: [{ role: "system", content: system }, ...history, ...fresh],
          tools,
        }),
      }),
    );
    const parsed = res.ok
      ? parseSse(await res.text())
      : { text: "", calls: [], error: String(asObject(asObject(await res.json())?.error)?.message ?? `status ${res.status}`) };
    if (parsed.error !== undefined) {
      failed = parsed.error;
      emit({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: parsed.error } });
      break;
    }
    fresh.push({ role: "assistant", content: parsed.text, ...(parsed.calls.length > 0 ? { tool_calls: parsed.calls } : {}) });
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: parsed.text }] } });
    for (const call of parsed.calls) {
      const rawName = call.function.name;
      const bridged = bridgeNames.has(rawName) ? rawName : bridgeNames.has(`pol_${rawName}`) ? `pol_${rawName}` : undefined;
      const toolName = bridged ?? rawName;
      let args: Record<string, unknown> = {};
      try {
        args = asObject(JSON.parse(call.function.arguments || "{}")) ?? {};
      } catch {
        args = {};
      }
      const startEv = { type: "tool_execution_start", toolCallId: call.id, toolName, args };
      emit(startEv);
      await bridge.fire("tool_execution_start", startEv);
      let text: string;
      let isError = false;
      try {
        if (bridged) {
          const rpc = await gate.handle(
            new Request(`${gateUrl}/rpc`, {
              method: "POST",
              headers: auth,
              body: JSON.stringify({ tool: bridged, args, callId: call.id }),
            }),
          );
          const data = asObject(await rpc.json()) ?? {};
          if (!rpc.ok || data.ok === false) {
            throw new Error(typeof data.error === "string" ? data.error : `gate rpc ${bridged} failed with status ${rpc.status}`);
          }
          const out = data.parked ? data : data.result;
          text = typeof out === "string" ? out : JSON.stringify(out);
        } else if (PI_BUILTIN_TOOLS.some((t) => t.function.name === rawName)) {
          text = runBuiltin(rawName, args, workspace, pathEnv);
        } else {
          throw new Error(`Tool ${rawName} not found`);
        }
      } catch (err) {
        text = err instanceof Error ? err.message : String(err);
        isError = true;
      }
      const endEv = { type: "tool_execution_end", toolCallId: call.id, toolName, result: { content: [{ type: "text", text }] }, isError };
      emit(endEv);
      await bridge.fire("tool_execution_end", endEv);
      fresh.push({ role: "tool", tool_call_id: call.id, content: text });
    }
    const next = await bridge.nextInput(parsed.calls.length > 0);
    if (next) fresh.push({ role: "user", content: next });
    else if (parsed.calls.length === 0) break;
  }

  if (persist) {
    mkdirSync(dirname(sessionFile), { recursive: true });
    writeFileSync(sessionFile, [...history, ...fresh].map((m) => JSON.stringify(m)).join("\n"), "utf8");
  }
  return { stdout: `${lines.join("\n")}\n`, exitCode: failed === undefined ? 0 : 1 };
}

export interface FakePiVmOptions {
  readonly piInstalled?: boolean;
  readonly piBinDir?: string;
}

export function createPiVm(baseDir: string, opts: FakePiVmOptions = {}) {
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string; readonly pool: string }>();
  const createdVms: string[] = [];
  const createdAt = new Map<string, string>();
  const removedVms: string[] = [];
  const pausedVms: string[] = [];
  const resumedVms: string[] = [];
  const rawCommands: string[] = [];
  const shellCommands: string[] = [];
  const piRuns: FakePiRun[] = [];
  let gate: GateLike | undefined;
  const pathEnv = [...(opts.piBinDir ? [opts.piBinDir] : []), dirname(process.execPath), process.env.PATH ?? "/usr/bin:/bin"].join(":");

  const unquote = (raw: string): string => {
    const t = raw.trim();
    return t.startsWith("'") && t.endsWith("'") ? t.slice(1, -1).replace(/'"'"'/g, "'") : t;
  };

  const allocateVm = (vmName: string, command: string): void => {
    const pool = / --pool=([^ ]+)/.exec(command)?.[1];
    if (!pool) throw new Error("Missing shared pool.");
    const workspace = join(baseDir, vmName, "workspace");
    const tmp = join(baseDir, vmName, "tmp");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(tmp, { recursive: true });
    vmDirs.set(vmName, { workspace, tmp, pool });
    createdVms.push(vmName);
    createdAt.set(vmName, new Date().toISOString());
  };

  const ok = (text: string): Response => new Response(text, { status: 200, headers: { "x-exe-exit": "0" } });
  const ndjson = (stdout: string, stderr: string, exitCode: number): Response =>
    new Response(
      [
        ...(stdout ? [JSON.stringify({ stdout: Buffer.from(stdout, "utf8").toString("base64") })] : []),
        ...(stderr ? [JSON.stringify({ stderr: Buffer.from(stderr, "utf8").toString("base64") })] : []),
        JSON.stringify({ exit_code: exitCode }),
      ].join("\n"),
      { status: 200, headers: { "content-type": "application/x-ndjson" } },
    );

  const fetcher: typeof fetch = (input, init) => {
    const signal = init?.signal;
    if (!signal) return handle(input, init);
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<Response>((resolve, reject) => {
      const onAbort = (): void => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      handle(input, init)
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", onAbort));
    });
  };

  const handle = async (_input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === "string" ? init.body : "";
    rawCommands.push(body);
    if (body === "ls --json") {
      const vms = Array.from(vmDirs.keys(), (vm_name) => ({
        vm_name,
        created_at: createdAt.get(vm_name),
        type: "pool",
        pool_name: vmDirs.get(vm_name)?.pool,
        tags: ["pol-sbx"],
        status:
          pausedVms.filter((name) => name === vm_name).length > resumedVms.filter((name) => name === vm_name).length ? "paused" : "running",
      }));
      return ndjson(JSON.stringify({ vms }), "", 0);
    }
    if (body.startsWith("cp ")) {
      const m = /^cp\s+([a-z0-9-]+)\s+([a-z0-9-]+)/i.exec(body);
      if (!m?.[2]) return new Response("bad cp", { status: 400, headers: { "x-exe-exit": "1" } });
      allocateVm(m[2], body);
      return ok("cloned\n");
    }
    if (body.startsWith("new ")) {
      const m = /--name\s+([a-z0-9-]+)/i.exec(body);
      if (!m?.[1]) return new Response("bad new", { status: 400, headers: { "x-exe-exit": "1" } });
      allocateVm(m[1], body);
      return ok("created\n");
    }
    if (body.startsWith("tag ") || body.startsWith("egress ")) return ok("ok\n");
    if (body.startsWith("pause ")) {
      pausedVms.push(body.slice(6).trim());
      return ok("paused\n");
    }
    if (body.startsWith("resume ")) {
      resumedVms.push(body.slice(7).trim());
      return ok("resumed\n");
    }
    if (body.startsWith("rm ")) {
      const vmName = body.slice(3).trim();
      vmDirs.delete(vmName);
      rmSync(join(baseDir, vmName), { recursive: true, force: true });
      removedVms.push(vmName);
      return ok("removed\n");
    }
    if (body.startsWith("ssh ")) {
      const m = /^ssh\s+([a-z0-9-]+)\s+([\s\S]+)$/i.exec(body);
      const vm = m?.[1];
      const dirs = vm ? vmDirs.get(vm) : undefined;
      if (!vm || !dirs || !m?.[2]) return new Response("unknown vm", { status: 404, headers: { "x-exe-exit": "1" } });
      const raw = unquote(m[2]);
      if (opts.piBinDir === undefined) {
        const xfer = parseVmTransferCommand(raw);
        const activeGate = gate;
        if (xfer && activeGate) {
          const gateFetch: typeof fetch = (url, reqInit) => activeGate.handle(new Request(String(url), reqInit));
          try {
            if (xfer.mode === "pull") {
              await executeWorkspacePull(dirs.workspace, dirs.tmp, xfer, gateFetch);
            } else {
              await executeWorkspacePush(dirs.workspace, xfer, gateFetch);
            }
            return ndjson("", "", 0);
          } catch (err) {
            return ndjson("", err instanceof Error ? err.message : String(err), 1);
          }
        }
        const fast = tryFastSsh(raw, dirs);
        if (fast) return ndjson(fast.stdout, fast.stderr, fast.exitCode);
      }
      const remote = parseRemoteCommand(raw);
      if (opts.piBinDir === undefined) {
        if (invokesPi(remote.code, remote.env)) {
          if (opts.piInstalled === false) return ndjson("", "", 127);
          if (!gate) throw new Error("fake pi has no gate attached");
          if (remote.code.includes(CLEAR_BOT_SKILLS)) {
            if (lstatSync(join(dirs.workspace, ".pol"), { throwIfNoEntry: false })?.isSymbolicLink()) {
              return ndjson("", "", 1);
            }
            rmSync(join(dirs.workspace, BOT_SKILL_DIR), { recursive: true, force: true });
          }
          if (remote.code.includes("mkdir -p ./.pi")) {
            mkdirSync(join(dirs.workspace, ".pi"), { recursive: true });
          }
          const res = await runFakePi(gate, remote.env, dirs.workspace, pathEnv, piRuns, vm, remote.code);
          return ndjson(res.stdout, "", res.exitCode);
        }
        if (remote.bin === "sh" && (remote.cwd === undefined || remote.cwd === "/workspace") && remote.code === CLEAR_BOT_SKILLS) {
          if (lstatSync(join(dirs.workspace, ".pol"), { throwIfNoEntry: false })?.isSymbolicLink()) {
            return ndjson("", "", 1);
          }
          rmSync(join(dirs.workspace, BOT_SKILL_DIR), { recursive: true, force: true });
          return ndjson("", "", 0);
        }
      }
      const inner = raw
        .replace(/POL_XFER_TMP=\/tmp(?![A-Za-z0-9_-])/g, `POL_XFER_TMP=${dirs.tmp}`)
        .replace(/\/workspace(?![A-Za-z0-9_-])/g, dirs.workspace)
        .replace(/\/tmp\/pol-ckpt\.tar\.zst/g, `${dirs.tmp}/pol-ckpt.tar.zst`)
        .replace(/\/tmp\/run(-[a-z0-9]+)?\.(mjs|py|sh)/g, (_s, id: string | undefined, ext: string) => `${dirs.tmp}/run${id ?? ""}.${ext}`);
      shellCommands.push(inner);
      const proc = await new Promise<{ readonly stdout: string; readonly stderr: string; readonly status: number }>((resolve) => {
        const child = spawn("sh", ["-c", inner], {
          cwd: dirs.workspace,
          env: { PATH: pathEnv, HOME: dirs.tmp },
          stdio: ["ignore", "pipe", "pipe"],
        });
        const outChunks: Buffer[] = [];
        const errChunks: Buffer[] = [];
        const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
        timer.unref?.();
        child.stdout.on("data", (d: Buffer) => outChunks.push(d));
        child.stderr.on("data", (d: Buffer) => errChunks.push(d));
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({
            stdout: Buffer.concat(outChunks).toString("utf8"),
            stderr: Buffer.concat(errChunks).toString("utf8"),
            status: code ?? 1,
          });
        });
      });
      return ndjson(proc.stdout, proc.stderr, proc.status);
    }
    return new Response("unsupported", { status: 400, headers: { "x-exe-exit": "1" } });
  };

  return {
    fetcher,
    vmDirs,
    createdVms,
    removedVms,
    pausedVms,
    resumedVms,
    rawCommands,
    shellCommands,
    piRuns,
    getPublicGateUrl: (): string => GATE_URL,
    attach(next: GateLike): void {
      gate = next;
    },
    sandbox(extra: Partial<ExeDevSandboxOptions> = {}): SandboxBackend {
      return exeDevSandbox({
        baseUrl: "https://exe.dev",
        token: "exe1_fake_pi",
        image: "exeuntu",
        baseVm: "pol-agent-base",
        egress: "all",
        ...extra,
        fetcher,
      });
    },
  };
}

export type PiVm = ReturnType<typeof createPiVm>;
