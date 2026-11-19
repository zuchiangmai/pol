// A small city V0.2's own code made (fixtures/v02-city): sibian-os's keyring,
// facts, relay rules and serve.py, driven as a browser does, then its KEEP
// folder copied as the server left it (the tag files and the did:webvh
// witness files; never its keys). The people are invented; their keys were
// made fresh by V0.2's keyring for the rehearsal.
//
//   coordinator-a  founded the city; a notice, a topic, a comment, a check-in to sign
//   curator-a      curator; approves events; an item hidden by itself, one another person tried to hide
//   resident-a     hosts two events (Asia/Shanghai, one edited); a note, a link, a private note
//   webvh-a        moved to did:webvh (keyring version 2, K₁); hosts an event in version 3 records
//   webvh-b        moved to did:webvh and rotated once (K₁ out, K₂ in); a link under K₁, a note under K₂
//
// keyrings.json: each version 2 keyring as V0.2 left it in the browser (its
// signing key as JWK), and webvh-b's from before the rotation (a device left
// behind, still on K₁).

import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { base64urlDecode, type Signer, secretKeySigner } from "@pol/zu";
import type { Line } from "../src/corpus.ts";
import type { OldIdentity } from "../src/device.ts";
import { readKeep } from "../src/host.ts";

export const FIXTURE = join(import.meta.dirname, "fixtures", "v02-city");

export type Role = "coordinator-a" | "curator-a" | "resident-a" | "webvh-a" | "webvh-b";
export type KeyringRole = "webvh-a" | "webvh-b" | "webvh-b-before-rotation" | "resident-a";

interface Jwk {
  readonly d: string;
  readonly x: string;
  readonly kty: string;
  readonly crv: string;
}
interface Keyring {
  readonly id: string;
  readonly v: 1 | 2;
  readonly j?: number;
  readonly webvh?: string;
  readonly sign?: { readonly did: string; readonly jwk: Jwk };
  readonly jwk?: Jwk;
}

const json = <T>(name: string): T => JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as T;

export const people: Record<Role, string> = json("people.json");
export const ids: Record<string, string> = json("ids.json");
export const roster = (): Record<string, unknown> => json("roster.json");
export const keyrings: Record<KeyringRole, Keyring> = json("keyrings.json");
export const v02City = (): string => roster().city as string;

/** Every line of the fixture's tag files, as the host reads them. */
export const lines = (): Line[] => readKeep(join(FIXTURE, "KEEP"));

/** The signing key a keyring keeps: Kⱼ for version 2, K₀ for version 1. */
export function signerOf(role: KeyringRole): Signer {
  const k = keyrings[role];
  const jwk = (k.v === 2 ? k.sign?.jwk : k.jwk) as Jwk;
  return secretKeySigner(base64urlDecode(jwk.d));
}

/** The keyring as V0.2's IndexedDB holds it, its key a WebCrypto key, as findOld returns it. */
export async function oldIdentityOf(role: KeyringRole): Promise<OldIdentity> {
  const k = keyrings[role];
  const jwk = (k.v === 2 ? k.sign?.jwk : k.jwk) as Jwk;
  const privateKey = await crypto.subtle.importKey("jwk", { ...jwk }, { name: "Ed25519" }, true, ["sign"]);
  return k.v === 2 ? { id: k.id, v: 2, sign: { privateKey } } : { id: k.id, privateKey };
}

/** Copies the KEEP folder somewhere the host may read it (a test never writes into the fixture). */
export function copyKeep(to: string): void {
  cpSync(join(FIXTURE, "KEEP"), to, { recursive: true });
}
