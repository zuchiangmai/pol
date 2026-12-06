import { publicKeyOf, toMultikey } from "@pol/zu";
import type { Held } from "../../src/keys.ts";

export const CITY = "did:zu:citycitycitycitycity";
export const CITY_NAME = "测试城";
export const HOST = "https://city.test";

export const DID = "did:zu:bc57kuynij5us2z5llvflxqm";
export const NAME = "lin";
export const HANDLE = "lin.city.test";

export const SECRET = new Uint8Array(32).fill(7);
export const PUBLIC_KEY = toMultikey(publicKeyOf(SECRET));
export const ROTATION = new Uint8Array(32).fill(9);
export const KEY = "p256:CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk";

export const UNSAVED: Held = { did: DID, secret: SECRET, rotation: { curve: "p256", secret: ROTATION } };
export const KEPT: Held = { ...UNSAVED, saved: Date.UTC(2026, 10, 18), checked: Date.UTC(2026, 10, 18) };
export const SAVED: Held = { did: DID, secret: SECRET, saved: Date.UTC(2026, 10, 18) };
export const ELSEWHERE: Held = { did: DID, secret: SECRET };

export const OTHER_DID = "did:zu:otherotherotherotherot";
export const OTHER_SITE = "https://other.test";
export const OTHER_CITY = "别的城";
export const OTHER_CITY_DID = "did:zu:othercityothercityotherc";

export const NUMBER = "123 456";

export const ROOM = "0123456789abcdef0123456789abcdef";
export const CODE_KEY = "BGsX0fLhLEJH-Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU";
export const CODE = `${HOST}/.well-known/zu-relay/${ROOM}#${CODE_KEY}`;

export const WHY = "Failed to fetch";
