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
