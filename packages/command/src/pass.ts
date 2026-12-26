import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { isCityBoard } from "@pol/contract/market";
import type { ActionOutcome, CommandEffect } from "@pol/contract/outcome";
import {
  base64urlDecode,
  bodyCid,
  CAP_GRANT_TYPE,
  Cid,
  checkSignature,
  decode,
  ed25519DidKeyToMultikey,
  type Header,
  isValueMap,
  multikeyToDidKey,
  recordCid,
  secretKeySigner,
  type Value,
  type ValueMap,
} from "@pol/zu";

export const ASSISTANT_CREDENTIAL_TYPE = "pol/assistant-credential";
export const DAEMON_BROKER_TYPE = "pol/daemon-broker";

/** Parsed capability pass or credential scoping allowed apps, commands, effects, and expiry. */
export interface ScopedPass {
  readonly rawDigest: string;
  readonly issuer?: string;
  readonly grantee?: string;
  readonly city?: string;
  readonly key?: string;
  readonly allow: readonly string[];
  readonly effects?: readonly CommandEffect[];
  readonly until?: number;
  readonly signed: boolean;
  readonly capCid?: string;
  readonly holderDid?: string;
  readonly holderSecret?: Uint8Array;
  readonly brokerToken?: string;
  readonly brokerSocket?: string;
  readonly brokerDataDir?: string;
}

export interface PassStoreCheck {
  localQuery?(filter: {
    readonly by?: string;
    readonly type?: string;
    readonly key?: string;
  }): Promise<readonly { readonly body?: ValueMap | undefined }[]>;
}

function parseTimestampMs(raw: unknown, allowSecondsHeuristic: boolean): number {
  if (typeof raw !== "number" && typeof raw !== "bigint") {
    throw new Error("pass expiry must be a positive finite timestamp");
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error("pass expiry must be a positive finite timestamp");
  }
  if (allowSecondsHeuristic && n < 1_000_000_000_000) {
    return n * 1_000;
  }
  return Math.trunc(n);
}

function parseOptionalEnd(body: Record<string, unknown>): number | undefined {
  const hasEnd = Object.hasOwn(body, "end") && body.end !== undefined;
  const hasUntil = Object.hasOwn(body, "until") && body.until !== undefined;
  const hasExp = Object.hasOwn(body, "exp") && body.exp !== undefined;
  if (!hasEnd && !hasUntil && !hasExp) return undefined;
  const candidates: number[] = [];
  if (hasEnd) candidates.push(parseTimestampMs(body.end, false));
  if (hasUntil) candidates.push(parseTimestampMs(body.until, true));
  if (hasExp) candidates.push(parseTimestampMs(body.exp, true));
  return Math.min(...candidates);
}

function readStringList(value: unknown): string[] | undefined {
  if (typeof value === "string" && value.trim() !== "") return [value.trim()];
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim());
  return list.length > 0 ? list : undefined;
}

function parseOptionalEffects(body: Record<string, unknown>): CommandEffect[] | undefined {
  if (!Object.hasOwn(body, "effects") || body.effects === undefined) return undefined;
  const value = body.effects;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('pass effects must be a non-empty list of "read" or "write"');
  }
  const list: CommandEffect[] = [];
  for (const item of value) {
    if (item !== "read" && item !== "write") {
      throw new Error('pass effects may only contain "read" or "write"');
    }
    if (!list.includes(item)) list.push(item);
  }
  return list;
}

function extractAllow(body: Record<string, unknown>): string[] | undefined {
  return (
    readStringList(body.can) ??
    readStringList(body.allow) ??
    readStringList(body.calls) ??
    readStringList(body.commands) ??
    readStringList(body.scope)
  );
}

function decodeRawPassObject(input: string): Record<string, unknown> {
  const trimmed = input.trim();
  if (trimmed.startsWith("{")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("pass must decode to an object");
    }
    return parsed as Record<string, unknown>;
  }
  const stripped = trimmed.startsWith("zu-pass:") ? trimmed.slice("zu-pass:".length) : trimmed;
  const bytes = base64urlDecode(stripped);
  const asUtf8 = new TextDecoder().decode(bytes);
  if (asUtf8.trimStart().startsWith("{")) {
    const parsed: unknown = JSON.parse(asUtf8);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  }
  const decoded = decode(bytes);
  if (isValueMap(decoded)) return decoded as Record<string, unknown>;
  throw new Error("pass is neither valid JSON nor DRISL");
}

function toDrislValue(value: unknown): Value {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array ||
    Cid.isCid(value)
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(toDrislValue);
  if (typeof value === "object") {
    const out: ValueMap = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toDrislValue(v);
    }
    return out;
  }
  return null;
}

interface ParsedGrantHeader {
  readonly map: ValueMap;
  readonly by: string;
  readonly to?: string;
  readonly key: string;
  readonly pub: string;
}

function parseCidCandidate(v: unknown): Value {
  if (Cid.isCid(v)) return v;
  if (typeof v === "string") {
    try {
      return Cid.parse(v);
    } catch {
      return v;
    }
  }
  if (v !== null && typeof v === "object" && !Array.isArray(v) && "$link" in v && typeof (v as { $link?: unknown }).$link === "string") {
    try {
      return Cid.parse((v as { $link: string }).$link);
    } catch {
      return toDrislValue(v);
    }
  }
  return toDrislValue(v);
}

function parseHeader(raw: unknown): ParsedGrantHeader | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  if (rec.$type !== "record" || rec.type !== CAP_GRANT_TYPE) return undefined;
  if (typeof rec.by !== "string" || typeof rec.key !== "string" || typeof rec.pub !== "string") return undefined;
  if (rec.to !== undefined && typeof rec.to !== "string") return undefined;
  const sig =
    rec.sig instanceof Uint8Array
      ? rec.sig
      : typeof rec.sig === "string"
        ? base64urlDecode(rec.sig)
        : Array.isArray(rec.sig)
          ? Uint8Array.from(rec.sig.filter((n): n is number => typeof n === "number"))
          : undefined;
  if (!sig) return undefined;
  const map: ValueMap = {};
  for (const [k, v] of Object.entries(rec)) {
    if (k === "sig") {
      map.sig = sig;
    } else if (k === "body") {
      map.body = v === null ? null : parseCidCandidate(v);
    } else if (k === "prev" && Array.isArray(v)) {
      map.prev = v.map(parseCidCandidate);
    } else if (v !== undefined) {
      map[k] = toDrislValue(v);
    }
  }
  return {
    map,
    by: rec.by,
    ...(typeof rec.to === "string" ? { to: rec.to } : {}),
    key: rec.key,
    pub: rec.pub,
  };
}

function tryComputeHeaderCid(map: ValueMap): string | undefined {
  try {
    return recordCid(map as Header).toString();
  } catch {
    return undefined;
  }
}

function fsErrorCode(err: unknown): string | undefined {
  if (err !== null && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string") {
    return (err as { code: string }).code;
  }
  return undefined;
}

/** Formats a pass parsing error without leaking host filesystem paths. */
export function formatPassError(err: unknown): string {
  if (err instanceof Error && !("path" in err) && !("syscall" in err)) {
    return err.message;
  }
  return "Invalid or unreadable pass.";
}

export function loadPassText(tokenOrFile: string): string {
  const trimmed = tokenOrFile.trim();
  if (trimmed === "") throw new Error("empty pass argument");
  if (!trimmed.startsWith("{") && !trimmed.startsWith("zu-pass:")) {
    let st: ReturnType<typeof lstatSync> | undefined;
    try {
      st = lstatSync(trimmed, { throwIfNoEntry: false });
    } catch (err) {
      const code = fsErrorCode(err);
      if (code === "ENOENT" || code === "ENAMETOOLONG") {
        st = undefined;
      } else {
        throw new Error("pass file could not be read");
      }
    }
    if (st) {
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new Error("pass path must be a regular file");
      }
      try {
        return readFileSync(trimmed, "utf8");
      } catch {
        throw new Error("pass file could not be read");
      }
    }
  }
  return trimmed;
}

function parseAssistantCredential(rawDigest: string, obj: Record<string, unknown>): ScopedPass {
  if (obj.v !== 1) {
    throw new Error("assistant credential version must be 1");
  }
  if (typeof obj.cap !== "string" || obj.cap.trim() === "") {
    throw new Error("assistant credential must include a valid cap CID");
  }
  let capCid: string;
  try {
    capCid = Cid.parse(obj.cap.trim()).toString();
  } catch {
    throw new Error("assistant credential cap is not a valid CID");
  }
  if (typeof obj.who !== "string" || ed25519DidKeyToMultikey(obj.who) === undefined) {
    throw new Error("assistant credential who must be an Ed25519 did:key");
  }
  if (typeof obj.secret !== "string" || obj.secret.trim() === "") {
    throw new Error("assistant credential must include a base64url Ed25519 secret");
  }
  let secret: Uint8Array;
  try {
    secret = base64urlDecode(obj.secret.trim());
  } catch {
    throw new Error("assistant credential secret is not valid base64url");
  }
  if (secret.byteLength !== 32) {
    throw new Error("assistant credential secret must be 32 bytes");
  }
  const derivedDid = multikeyToDidKey(secretKeySigner(secret).pub);
  if (derivedDid !== obj.who) {
    throw new Error("assistant credential secret does not match who did:key");
  }
  const allow = extractAllow(obj);
  if (!allow) {
    throw new Error("assistant credential must declare non-empty can");
  }
  const effects = parseOptionalEffects(obj);
  const until = parseOptionalEnd(obj);
  const city = typeof obj.city === "string" && obj.city.trim() !== "" ? obj.city.trim() : undefined;
  const issuer = typeof obj.giver === "string" && obj.giver.trim() !== "" ? obj.giver.trim() : undefined;
  const key = typeof obj.key === "string" && obj.key.trim() !== "" ? obj.key.trim() : undefined;

  return {
    rawDigest,
    ...(issuer !== undefined ? { issuer } : {}),
    grantee: obj.who,
    holderDid: obj.who,
    holderSecret: secret,
    capCid,
    ...(city !== undefined ? { city } : {}),
    ...(key !== undefined ? { key } : {}),
    allow,
    ...(effects !== undefined ? { effects } : {}),
    ...(until !== undefined ? { until } : {}),
    signed: true,
  };
}

function parseDaemonBrokerCredential(rawDigest: string, obj: Record<string, unknown>): ScopedPass {
  if (obj.v !== 1) {
    throw new Error("daemon broker credential version must be 1");
  }
  if (typeof obj.token !== "string" || obj.token.trim() === "") {
    throw new Error("daemon broker credential must include a non-empty token");
  }
  const allow = extractAllow(obj);
  if (!allow) {
    throw new Error("daemon broker credential must declare non-empty can");
  }
  const effects = parseOptionalEffects(obj);
  const until = parseOptionalEnd(obj);
  const keyRaw = obj.key ?? obj.id;
  const key = typeof keyRaw === "string" && keyRaw.trim() !== "" ? keyRaw.trim() : undefined;
  const brokerSocket = typeof obj.socket === "string" && obj.socket.trim() !== "" ? obj.socket.trim() : undefined;
  const brokerDataDir = typeof obj.dataDir === "string" && obj.dataDir.trim() !== "" ? obj.dataDir.trim() : undefined;
  const city = typeof obj.city === "string" && obj.city.trim() !== "" ? obj.city.trim() : undefined;

  return {
    rawDigest,
    ...(key !== undefined ? { key } : {}),
    ...(city !== undefined ? { city } : {}),
    allow,
    ...(effects !== undefined ? { effects } : {}),
    ...(until !== undefined ? { until } : {}),
    brokerToken: obj.token.trim(),
    ...(brokerSocket !== undefined ? { brokerSocket } : {}),
    ...(brokerDataDir !== undefined ? { brokerDataDir } : {}),
    signed: false,
  };
}

/** Parses and verifies a `cap/grant` pass, `pol/assistant-credential`, or `pol/daemon-broker` token or regular file. */
export function parsePass(tokenOrFile: string): ScopedPass {
  const rawText = loadPassText(tokenOrFile);
  const rawDigest = createHash("sha256").update(rawText).digest("hex").slice(0, 32);
  const obj = decodeRawPassObject(rawText);

  if (obj.$type === ASSISTANT_CREDENTIAL_TYPE) {
    return parseAssistantCredential(rawDigest, obj);
  }
  if (obj.$type === DAEMON_BROKER_TYPE) {
    return parseDaemonBrokerCredential(rawDigest, obj);
  }

  if (obj.header !== undefined) {
    const header = parseHeader(obj.header);
    if (!header) throw new Error("cap/grant header is malformed");
    if (!checkSignature(header.map, header.pub)) {
      throw new Error("cap/grant signature verification failed");
    }
    if (obj.body === null || typeof obj.body !== "object" || Array.isArray(obj.body)) {
      throw new Error("cap/grant body must be an object");
    }
    const headerBody = header.map.body;
    if (!Cid.isCid(headerBody)) {
      throw new Error("cap/grant header is missing a valid body CID");
    }
    const drislBody = toDrislValue(obj.body);
    if (!isValueMap(drislBody)) {
      throw new Error("cap/grant body must be an object");
    }
    const expectedCid = bodyCid(drislBody);
    if (!Cid.fromBytes(headerBody.bytes).equals(expectedCid)) {
      throw new Error("cap/grant body does not match signed header CID");
    }
    const body = obj.body as Record<string, unknown>;
    const allow = extractAllow(body);
    if (!allow) throw new Error("cap/grant body must declare non-empty can/allow/calls/commands");
    const effects = parseOptionalEffects(body);
    const until = parseOptionalEnd(body);
    const who = typeof body.who === "string" && body.who.trim() !== "" ? body.who.trim() : undefined;
    const legacyGrantee = typeof body.to === "string" && body.to.trim() !== "" ? body.to.trim() : undefined;
    const grantee = who ?? legacyGrantee;
    const capCid = tryComputeHeaderCid(header.map);
    return {
      rawDigest,
      issuer: header.by,
      ...(header.to !== undefined ? { city: header.to } : {}),
      ...(grantee !== undefined ? { grantee } : {}),
      ...(who !== undefined ? { holderDid: who } : {}),
      ...(capCid !== undefined ? { capCid } : {}),
      key: header.key,
      allow,
      ...(effects !== undefined ? { effects } : {}),
      ...(until !== undefined ? { until } : {}),
      signed: true,
    };
  }

  const body = obj.body !== null && typeof obj.body === "object" && !Array.isArray(obj.body) ? (obj.body as Record<string, unknown>) : obj;
  const kind = obj.$type ?? obj.type;
  if (kind !== undefined && kind !== CAP_GRANT_TYPE) {
    throw new Error(`unsupported pass type "${String(kind)}"`);
  }
  const allow = extractAllow(body);
  if (!allow) throw new Error("pass must declare non-empty can/allow/calls/commands");
  const effects = parseOptionalEffects(body);
  const until = parseOptionalEnd(body);
  const who =
    typeof body.who === "string" && body.who.trim() !== ""
      ? body.who.trim()
      : typeof obj.who === "string" && obj.who.trim() !== ""
        ? obj.who.trim()
        : undefined;
  const granteeRaw = who ?? obj.grantee ?? body.to ?? body.grantee;
  const cityRaw = obj.city ?? obj.to ?? (who !== undefined && typeof body.to === "string" ? body.to : undefined);
  return {
    rawDigest,
    ...(typeof (obj.by ?? obj.giver ?? obj.issuer ?? body.issuer) === "string"
      ? { issuer: String(obj.by ?? obj.giver ?? obj.issuer ?? body.issuer) }
      : {}),
    ...(typeof granteeRaw === "string" && granteeRaw.trim() !== "" ? { grantee: granteeRaw.trim() } : {}),
    ...(who !== undefined ? { holderDid: who } : {}),
    ...(typeof cityRaw === "string" && cityRaw.trim() !== "" ? { city: cityRaw.trim() } : {}),
    ...(typeof obj.key === "string" ? { key: obj.key } : {}),
    allow,
    ...(effects !== undefined ? { effects } : {}),
    ...(until !== undefined ? { until } : {}),
    signed: false,
  };
}

function normalizeScopePattern(pattern: string): string {
  return pattern.trim().replace(/\//g, ".");
}

export function passAllows(pass: ScopedPass, app: string, command: string, effect?: CommandEffect): boolean {
  if (isCityBoard(app)) return false;
  if (pass.effects !== undefined) {
    if (pass.effects.length === 0) return false;
    if (effect !== undefined && !pass.effects.includes(effect)) return false;
  }
  const full = `${app}.${command}`;
  const isRemoteCapPass = pass.capCid !== undefined && pass.holderDid !== undefined;
  for (const raw of pass.allow) {
    const p = normalizeScopePattern(raw);
    if (p === "*" || p === "*.*" || p === full || p === app || p === `${app}.*`) return true;
    if (
      isRemoteCapPass &&
      (app === "host-demos" || app === "host-agent") &&
      (p === `demos.${command}` || p === "demos.*" || p === `agent.${command}` || p === "agent.*")
    )
      return true;
    if (isRemoteCapPass && app === "svc" && (command === "list" || command === "describe" || command === "call") && p.includes(".")) {
      return true;
    }
  }
  return false;
}

/** Validates expiry, local tombstone revocation, and scope of `pass` for `app.command`. */
export async function enforcePass(
  pass: ScopedPass,
  app: string,
  command: string,
  effect?: CommandEffect,
  options: { readonly now?: number; readonly store?: PassStoreCheck | undefined } = {},
): Promise<ActionOutcome<void>> {
  const now = options.now ?? Date.now();
  if (pass.until !== undefined && (!Number.isFinite(pass.until) || pass.until <= 0 || now >= pass.until)) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "This assistant pass has expired.",
        nextStep: "Request a fresh cap/grant pass from the account owner.",
      },
    };
  }
  if (pass.issuer && pass.key && options.store?.localQuery) {
    const held = await options.store.localQuery({ by: pass.issuer, type: CAP_GRANT_TYPE, key: pass.key });
    if (held.length > 0 && held[0]?.body === undefined) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: "This assistant pass has been revoked.",
          nextStep: "Request a new cap/grant pass from the account owner.",
        },
      };
    }
  }
  if (!passAllows(pass, app, command, effect)) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: `Pass does not allow ${app}.${command}.`,
        nextStep: `Request a cap/grant pass that includes "${app}.${command}" or "${app}.*", or run without --pass as the account owner.`,
      },
    };
  }
  return { ok: true, data: undefined };
}
