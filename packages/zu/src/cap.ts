import { ed25519DidKeyToMultikey } from "./auth.ts";
import { Cid } from "./cid.ts";
import type { Value, ValueMap } from "./drisl.ts";
import { isCallName, isServiceName } from "./svc.ts";

export const CAP_GRANT_TYPE = "cap/grant";

export interface PassGrant {
  readonly who: string;
  readonly can: readonly string[];
  readonly end?: number;
}

function isMap(v: Value | undefined): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !Cid.isCid(v);
}

function isPassCanEntry(entry: string): boolean {
  const slash = entry.indexOf("/");
  if (slash <= 0 || entry.indexOf("/", slash + 1) !== -1) return false;
  const service = entry.slice(0, slash);
  const call = entry.slice(slash + 1);
  return isServiceName(service) && (call === "*" || isCallName(call));
}

function normalizePassEnd(value: Value): number | undefined {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : undefined;
  if (typeof value === "bigint") {
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
    if (value < BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;
    return Number(value);
  }
  return undefined;
}

/** Validates a decoded `cap/grant` record body (`specs/cap.md` "A Pass"), or explains why it is malformed. */
export function parsePassGrant(body: Value): PassGrant | string {
  if (!isMap(body)) return "pass body is not a map";
  if (typeof body.who !== "string" || ed25519DidKeyToMultikey(body.who) === undefined) {
    return "who is not an Ed25519 did:key";
  }
  if (!Array.isArray(body.can) || body.can.length === 0) {
    return "can must be a non-empty list of service calls";
  }
  const can: string[] = [];
  for (const item of body.can) {
    if (typeof item !== "string" || !isPassCanEntry(item)) {
      return "can entry is neither <service>/<call> nor <service>/*";
    }
    can.push(item);
  }
  if (body.end === undefined) return { who: body.who, can };
  const end = normalizePassEnd(body.end);
  if (end === undefined) return "end is not an integer";
  return { who: body.who, can, end };
}

/** Whether `pass.can` permits calling `service/call` (`specs/cap.md` "Using a Pass"). */
export function passAllowsCall(pass: PassGrant, service: string, call: string): boolean {
  if (!isServiceName(service) || !isCallName(call)) return false;
  return pass.can.includes(`${service}/${call}`) || pass.can.includes(`${service}/*`);
}
