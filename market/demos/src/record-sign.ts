import { encode, fromJson, toHex, type ValueMap } from "@pol/zu";
import type { DemosCtx } from "./bus.ts";
import { SIGNING_REQUEST } from "./model.ts";
import { parseEventJson } from "./turns.ts";

export async function signRequested(store: DemosCtx["store"], input: string | undefined): Promise<string | undefined> {
  const request = input === undefined ? undefined : parseEventJson(input);
  if (request?.kind !== SIGNING_REQUEST) return undefined;
  const { type, key, city, body } = request as { type: string; key: string; city: string; body: unknown };
  try {
    const signed = fromJson(body) as ValueMap;
    const header = await store.write({ type, key, to: city, body: signed });
    return JSON.stringify({ headerHex: toHex(encode(header)), bodyHex: toHex(encode(signed)) });
  } catch (cause) {
    throw new Error("Couldn’t sign this on your device. Nothing was published.", { cause });
  }
}
