// The one set of made-up data the identity screens are drawn with: each
// screen's HTML is kept in this folder. Made-up keys only: the signing key
// and the recovery key are fixed bytes, so what is derived from them (the
// public key, the recovery key as written) is the same at each drawing. The
// tests that draw these run with the source words (zh-Hans).

import { publicKeyOf, toMultikey } from "@pol/zu";
import type { Held } from "../../src/keys.ts";

/** The city the page shows. */
export const CITY = "did:zu:citycitycitycitycity";
export const CITY_NAME = "测试城";
/** The page's own origin, whose host is the city's. */
export const HOST = "https://city.test";

/** The person on this device. */
export const DID = "did:zu:bc57kuynij5us2z5llvflxqm";
export const NAME = "lin";
/** The handle the city issued for that name (specs/map.md). */
export const HANDLE = "lin.city.test";

/** The signing key's 32 bytes: never on any screen. */
export const SECRET = new Uint8Array(32).fill(7);
export const PUBLIC_KEY = toMultikey(publicKeyOf(SECRET));
/** The rotation key's 32 bytes; as the person saves it, `KEY`. */
export const ROTATION = new Uint8Array(32).fill(9);
export const KEY = "p256:CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk";

/** This device made the identity and still holds the recovery key's only copy. */
export const UNSAVED: Held = { did: DID, secret: SECRET, rotation: { curve: "p256", secret: ROTATION } };
/** The recovery key was saved and filled back here, and this device keeps its copy (owner 2026-11-21). */
export const KEPT: Held = { ...UNSAVED, saved: Date.UTC(2026, 10, 18), checked: Date.UTC(2026, 10, 18) };
/** The recovery key was saved and checked here, and this device dropped its copy (before 2026-11-21). */
export const SAVED: Held = { did: DID, secret: SECRET, saved: Date.UTC(2026, 10, 18) };
/** Logged in from another device: this one never held the key. */
export const ELSEWHERE: Held = { did: DID, secret: SECRET };

/** Another device's identity, which taking a key replaces. */
export const OTHER_DID = "did:zu:otherotherotherotherot";
/** The site another device logs in at, and its city. */
export const OTHER_SITE = "https://other.test";
export const OTHER_CITY = "别的城";

/** The number both devices show, as the page spaces it. */
export const NUMBER = "123 456";

/** A code's room and its public key: a P-256 point (the generator), so a code reads back. */
export const ROOM = "0123456789abcdef0123456789abcdef";
export const CODE_KEY = "BGsX0fLhLEJH-Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU";
export const CODE = `${HOST}/.well-known/zu-relay/${ROOM}#${CODE_KEY}`;

/** What went wrong, as the page says it. */
export const WHY = "Failed to fetch";
