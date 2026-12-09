import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ActionOutcome, Prompt } from "@pol/contract/outcome";
import { stringifyJson } from "./json-codec.ts";

const APPROVALS_DIR = "approvals";
const SECRET_FILE = "approval-secret.key";
const DEFAULT_TTL_MS = 5 * 60_000;
const TOKEN_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

interface PendingApproval {
  readonly id: string;
  readonly app: string;
  readonly command: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly city?: string;
  readonly local: boolean;
  readonly passDigest?: string;
  readonly idempotencyKey?: string;
  readonly prompt?: Prompt;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly used: boolean;
  readonly mac: string;
}

/** HMAC-authenticated single-use approval token minted for `needs_approval` commands. */
export interface CreatedApproval {
  readonly token: string;
  readonly id: string;
  readonly app: string;
  readonly command: string;
  readonly expiresAt: number;
  readonly prompt?: Prompt;
}

function ensurePrivateDir(dir: string): void {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const created = lstatSync(dir);
    if (created.isSymbolicLink() || !created.isDirectory()) {
      throw new Error("refusing to use non-directory or symlink for approval storage");
    }
    chmodSync(dir, 0o700);
  } else if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error("refusing to use non-directory or symlink for approval storage");
  } else if ((st.mode & 0o777) !== 0o700) {
    chmodSync(dir, 0o700);
  }
}

function writePrivateFile(path: string, content: string): void {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st && (st.isSymbolicLink() || !st.isFile())) {
    throw new Error("refusing to write symlink or non-regular file in approval storage");
  }
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_TRUNC | noFollow, 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeFileSync(fd, content, "utf8");
  } finally {
    closeSync(fd);
  }
}

function readPrivateFile(path: string): string | undefined {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return undefined;
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error("refusing to read symlink or non-regular file in approval storage");
  }
  return readFileSync(path, "utf8");
}

function loadOrCreateSecret(dataDir: string): Buffer {
  ensurePrivateDir(dataDir);
  const secretPath = join(dataDir, SECRET_FILE);
  const existing = readPrivateFile(secretPath);
  if (existing !== undefined) {
    return Buffer.from(existing.trim(), "hex");
  }
  const secret = randomBytes(32);
  writePrivateFile(secretPath, secret.toString("hex"));
  return secret;
}

function readSecret(dataDir: string): Buffer | undefined {
  const secretPath = join(dataDir, SECRET_FILE);
  const existing = readPrivateFile(secretPath);
  return existing !== undefined ? Buffer.from(existing.trim(), "hex") : undefined;
}

function canonicalPayload(record: Omit<PendingApproval, "mac">): string {
  return stringifyJson({
    id: record.id,
    app: record.app,
    command: record.command,
    args: record.args,
    city: record.city ?? "",
    local: record.local,
    passDigest: record.passDigest ?? "",
    ...(record.idempotencyKey !== undefined ? { idempotencyKey: record.idempotencyKey } : {}),
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
  });
}

function computeMac(secret: Buffer, record: Omit<PendingApproval, "mac">): string {
  return createHmac("sha256", secret).update(canonicalPayload(record)).digest("base64url");
}

function macMatches(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Creates and persists a `0600` HMAC-signed approval token under `dataDir`. */
export function createApprovalToken(
  dataDir: string,
  input: {
    readonly app: string;
    readonly command: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly city?: string;
    readonly local: boolean;
    readonly passDigest?: string;
    readonly idempotencyKey?: string;
    readonly prompt?: Prompt;
    readonly now?: number;
    readonly ttlMs?: number;
  },
): CreatedApproval {
  const secret = loadOrCreateSecret(dataDir);
  const dir = join(dataDir, APPROVALS_DIR);
  ensurePrivateDir(dir);
  const now = input.now ?? Date.now();
  const id = randomBytes(18).toString("base64url");
  const base: Omit<PendingApproval, "mac"> = {
    id,
    app: input.app,
    command: input.command,
    args: input.args,
    ...(input.city !== undefined ? { city: input.city } : {}),
    local: input.local,
    ...(input.passDigest !== undefined ? { passDigest: input.passDigest } : {}),
    ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
    ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
    createdAt: now,
    expiresAt: now + (input.ttlMs ?? DEFAULT_TTL_MS),
    used: false,
  };
  const mac = computeMac(secret, base);
  const full: PendingApproval = { ...base, mac };
  writePrivateFile(join(dir, `${id}.json`), stringifyJson(full));
  return {
    token: `${id}.${mac}`,
    id,
    app: full.app,
    command: full.command,
    expiresAt: full.expiresAt,
    ...(full.prompt ? { prompt: full.prompt } : {}),
  };
}

/** Verifies and atomically marks an approval token as consumed. */
export function consumeApprovalToken(dataDir: string, token: string, now: number = Date.now()): ActionOutcome<PendingApproval> {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Invalid or tampered approval token.",
        nextStep: "Re-run the original command to obtain a fresh approval token.",
      },
    };
  }
  const id = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!TOKEN_ID_RE.test(id)) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Invalid or tampered approval token.",
        nextStep: "Re-run the original command to obtain a fresh approval token.",
      },
    };
  }
  let secret: Buffer | undefined;
  try {
    secret = readSecret(dataDir);
  } catch {
    secret = undefined;
  }
  if (!secret) {
    return {
      ok: false,
      error: {
        code: "not_found",
        retryable: false,
        messageKey: "Approval token not found.",
        nextStep: "Re-run the original command to obtain a fresh approval token.",
      },
    };
  }
  const filePath = join(dataDir, APPROVALS_DIR, `${id}.json`);
  let raw: string | undefined;
  try {
    raw = readPrivateFile(filePath);
  } catch {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Invalid or tampered approval token.",
        nextStep: "Re-run the original command to obtain a fresh approval token.",
      },
    };
  }
  if (raw === undefined) {
    return {
      ok: false,
      error: {
        code: "not_found",
        retryable: false,
        messageKey: "Approval token not found.",
        nextStep: "Re-run the original command to obtain a fresh approval token.",
      },
    };
  }
  let parsed: PendingApproval;
  try {
    parsed = JSON.parse(raw) as PendingApproval;
  } catch {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Invalid or tampered approval token.",
        nextStep: "Re-run the original command to obtain a fresh approval token.",
      },
    };
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    parsed.id !== id ||
    typeof parsed.app !== "string" ||
    typeof parsed.command !== "string" ||
    typeof parsed.mac !== "string"
  ) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Invalid or tampered approval token.",
        nextStep: "Re-run the original command to obtain a fresh approval token.",
      },
    };
  }
  const expectedMac = computeMac(secret, parsed);
  if (!macMatches(expectedMac, sig) || !macMatches(expectedMac, parsed.mac)) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Invalid or tampered approval token.",
        nextStep: "Re-run the original command to obtain a fresh approval token.",
      },
    };
  }
  if (parsed.used) {
    return {
      ok: false,
      error: {
        code: "conflict",
        retryable: false,
        messageKey: "Approval token was already used.",
        nextStep: "Re-run the original command if you need to perform this action again.",
      },
    };
  }
  if (now > parsed.expiresAt) {
    return {
      ok: false,
      error: {
        code: "unavailable",
        retryable: false,
        messageKey: "Approval token has expired.",
        nextStep: "Re-run the original command to obtain a fresh approval token.",
      },
    };
  }
  const consumed: PendingApproval = { ...parsed, used: true };
  writePrivateFile(filePath, stringifyJson(consumed));
  return { ok: true, data: parsed };
}
