import { ARCHIVE_TEXT_LIMIT, isArchiveText } from "@pol/app-kit";
import type { Storage } from "@pol/host";
import { SvcFailure } from "@pol/svc-kit";
import {
  base64urlEncode,
  CAP_GRANT_TYPE,
  Cid,
  DRISL,
  decode,
  fromHex,
  isHeldBack,
  isKey,
  multikeyToDidKey,
  type PassGrant,
  parsePassGrant,
  passAllowsCall,
  randomKey,
  randomSecretKey,
  secretKeySigner,
  toHex,
  type Value,
  type ValueMap,
} from "@pol/zu";
import type { AgentCityPassRow } from "./store.ts";

export const CITY_PASS_DEFAULT_SCOPES = ["ai/*", "art/*", "stt/*", "link/*", "agent/publish-notice", "agent/publish-archive"] as const;

export const CITY_PASS_AVAILABLE_SCOPES = [
  "ai/*",
  "art/*",
  "stt/*",
  "link/*",
  "echo/*",
  "geo/*",
  "agent/publish-notice",
  "agent/publish-archive",
] as const;

const DISALLOWED_CITY_PASS_CALLS = new Set(["key", "state", "pass-grant", "pass-list", "pass-revoke"]);

export interface CityRecordSigner {
  putRecord(type: string, key: string, body: ValueMap): Promise<{ readonly stat: string; readonly cid?: Cid }>;
  remove(type: string, key: string): Promise<{ readonly stat: string; readonly cid?: Cid }>;
}

export function normalizeCityPassBotId(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!clean || clean.length > 64 || !/^[a-z0-9][a-z0-9_-]*$/.test(clean)) {
    throw new SvcFailure("bad", "bot must be a valid identifier (1-64 lowercase letters, digits, - or _)");
  }
  return clean;
}

export function cityPassRecordKey(bot: string, explicitKey?: string): string {
  const candidate = explicitKey?.trim() ? explicitKey.trim() : `city-agent-${bot}`;
  if (!isKey(candidate)) {
    throw new SvcFailure("bad", `invalid cap/grant record key: ${candidate}`);
  }
  return candidate;
}

export function validateCityPassCan(rawCan: readonly string[]): string[] {
  const can: string[] = [];
  for (const item of rawCan) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const slash = trimmed.indexOf("/");
    if (slash <= 0 || trimmed.indexOf("/", slash + 1) !== -1) {
      throw new SvcFailure("bad", `invalid capability scope "${trimmed}"; expected <service>/<call> or <service>/*`);
    }
    const service = trimmed.slice(0, slash);
    const call = trimmed.slice(slash + 1);
    if (service === "agent" && call === "*") {
      throw new SvcFailure("bad", 'city passes cannot grant "agent/*"; list specific calls such as "agent/publish-notice"');
    }
    if (DISALLOWED_CITY_PASS_CALLS.has(call)) {
      throw new SvcFailure("bad", `city passes cannot grant privileged call "${trimmed}"`);
    }
    if (!can.includes(trimmed)) can.push(trimmed);
  }
  if (can.length === 0) {
    throw new SvcFailure("bad", "can must include at least one allowed service call");
  }
  const probeDid = multikeyToDidKey(secretKeySigner(randomSecretKey()).pub);
  const check = parsePassGrant({ who: probeDid, can });
  if (typeof check === "string") {
    throw new SvcFailure("bad", check);
  }
  return can;
}

export function generateCityAgentKey(): { readonly who: string; readonly secretHex: string } {
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  return {
    who: multikeyToDidKey(signer.pub),
    secretHex: toHex(secret),
  };
}

export interface LiveCityPassCheck {
  readonly active: boolean;
  readonly grant?: PassGrant;
  readonly reason?: string;
}

export function verifyLiveCityPass(
  storage: Storage | undefined,
  city: string,
  pass: Pick<AgentCityPassRow, "who" | "cap" | "key" | "end">,
  nowMs: number,
): LiveCityPassCheck {
  if (!storage) {
    if (pass.end !== undefined && pass.end <= nowMs) return { active: false, reason: "expired" };
    return { active: false, reason: "storage unavailable" };
  }
  let capCid: Cid;
  try {
    capCid = Cid.parse(pass.cap);
  } catch {
    return { active: false, reason: "invalid cap CID" };
  }
  const nowInt = Math.trunc(nowMs);
  storage.releaseHeldBack(nowInt);
  const found = storage.find(capCid);
  if (!found) return { active: false, reason: "cap/grant record not found" };
  const { store, header } = found;
  if (isHeldBack(header.at, nowInt)) return { active: false, reason: "cap/grant record held back" };
  if (header.type !== CAP_GRANT_TYPE || header.body === null) return { active: false, reason: "cap/grant removed" };
  if (header.by !== city || header.to !== city) return { active: false, reason: "cap/grant issuer or city mismatch" };
  const active = store.current(CAP_GRANT_TYPE, header.key);
  if (!active?.cid.equals(capCid) || store.isGone(capCid)) {
    return { active: false, reason: "cap/grant superseded or revoked" };
  }
  const bodyBytes = store.getBody(header.body) ?? storage.catalog.anyBody(header.body);
  if (!bodyBytes || header.body.codec !== DRISL || !header.body.matches(bodyBytes)) {
    return { active: false, reason: "cap/grant body missing" };
  }
  let decoded: Value;
  try {
    decoded = decode(bodyBytes);
  } catch {
    return { active: false, reason: "cap/grant body malformed" };
  }
  const parsed = parsePassGrant(decoded);
  if (typeof parsed === "string") return { active: false, reason: parsed };
  if (parsed.who !== pass.who) return { active: false, reason: "cap/grant holder mismatch" };
  if (parsed.end !== undefined && BigInt(parsed.end) <= BigInt(nowInt)) {
    return { active: false, reason: "cap/grant expired" };
  }
  return { active: true, grant: parsed };
}

export function verifyLivePassCall(
  storage: Storage | undefined,
  city: string,
  holderDid: string | undefined,
  capCidStr: string | undefined,
  service: string,
  call: string,
  nowMs: number,
): LiveCityPassCheck {
  if (!holderDid || !capCidStr) {
    return { active: false, reason: "no city cap/grant pass is attached to this session" };
  }
  const check = verifyLiveCityPass(storage, city, { who: holderDid, cap: capCidStr, key: "" }, nowMs);
  if (!check.active || !check.grant) return check;
  if (!passAllowsCall(check.grant, service, call)) {
    return { active: false, reason: `city cap/grant pass does not allow ${service}/${call}` };
  }
  return check;
}

export function formatAssistantCredentialJson(pass: AgentCityPassRow): string {
  const secretBytes = fromHex(pass.secretHex);
  return `${JSON.stringify(
    {
      $type: "pol/assistant-credential",
      v: 1,
      city: pass.city,
      giver: pass.city,
      key: pass.key,
      cap: pass.cap,
      who: pass.who,
      secret: base64urlEncode(secretBytes),
      can: [...pass.can],
      ...(pass.end !== undefined ? { end: pass.end } : {}),
    },
    null,
    2,
  )}\n`;
}

export interface PublishNoticeInput {
  readonly title?: string;
  readonly text: string;
  readonly pinned?: boolean;
  readonly key?: string;
  readonly bot?: string;
  readonly job?: string;
}

export interface PublishArchiveInput {
  readonly title: string;
  readonly kind?: string;
  readonly text?: string;
  readonly url?: string;
  readonly about?: string;
  readonly desc?: string;
  readonly tags?: readonly string[];
  readonly key?: string;
  readonly bot?: string;
  readonly job?: string;
}

export function buildNoticePublishRecord(
  input: PublishNoticeInput,
  provenance: { readonly agent: string; readonly cap?: string },
): { readonly key: string; readonly body: ValueMap } {
  const text = input.text.trim();
  if (!text) throw new SvcFailure("bad", "notice text is required");
  const title = input.title?.trim();
  const key = input.key?.trim() ? input.key.trim() : `notice-${randomKey()}`;
  if (!isKey(key)) throw new SvcFailure("bad", `invalid notice record key: ${key}`);
  const via: ValueMap = {
    agent: provenance.agent,
    ...(provenance.cap ? { cap: provenance.cap } : {}),
    ...(input.bot?.trim() ? { bot: input.bot.trim().slice(0, 64) } : {}),
    ...(input.job?.trim() ? { job: input.job.trim().slice(0, 120) } : {}),
  };
  return {
    key,
    body: {
      ...(title ? { title: title.slice(0, 80) } : {}),
      text: text.slice(0, 4000),
      ...(input.pinned === true ? { pinned: true } : {}),
      via,
    },
  };
}

export function buildArchivePublishRecord(
  input: PublishArchiveInput,
  provenance: { readonly agent: string; readonly cap?: string },
): { readonly key: string; readonly body: ValueMap } {
  const title = input.title.trim();
  if (!title) throw new SvcFailure("bad", "archive item title is required");
  const rawKind = input.kind?.trim().toLowerCase() || "text";
  const kind = rawKind === "note" || rawKind === "quote" ? "text" : rawKind;
  if (kind !== "link" && !isArchiveText(kind)) throw new SvcFailure("bad", "unknown archive item kind");
  const text = input.text;
  const url = input.url?.trim();
  if (kind === "link" && !url) throw new SvcFailure("bad", "archive link item requires url");
  if (kind !== "link" && !text?.trim()) throw new SvcFailure("bad", "archive text is required");
  if (text && text.length > ARCHIVE_TEXT_LIMIT) throw new SvcFailure("bad", "archive text is too long");
  if (input.tags && input.tags.length > 12) throw new SvcFailure("bad", "too many archive tags");
  const key = input.key?.trim() ? input.key.trim() : `arc-${randomKey()}`;
  if (!isKey(key)) throw new SvcFailure("bad", `invalid archive record key: ${key}`);
  const tags = (input.tags ?? [])
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .map((t) => t.slice(0, 40));
  const via: ValueMap = {
    agent: provenance.agent,
    ...(provenance.cap ? { cap: provenance.cap } : {}),
    ...(input.bot?.trim() ? { bot: input.bot.trim().slice(0, 64) } : {}),
    ...(input.job?.trim() ? { job: input.job.trim().slice(0, 120) } : {}),
  };
  return {
    key,
    body: {
      kind,
      title: title.slice(0, 120),
      ...(url ? { url: url.slice(0, 2000) } : {}),
      ...(text ? { text } : {}),
      ...(input.about?.trim() ? { about: input.about.trim().slice(0, 1000) } : {}),
      ...(input.desc?.trim() ? { desc: input.desc.trim().slice(0, 400) } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      via,
    },
  };
}
