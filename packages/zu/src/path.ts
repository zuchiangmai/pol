// Paths, types, keys, DIDs and handles: the syntax of specs/path.md,
// specs/did.md ("DID Identifier Syntax") and specs/map.md ("Handle Identifier Syntax").

// ------------------------------------------------------------------ types

const TYPE = /^[a-z][a-z0-9-]{0,31}\/[a-z0-9-]{1,32}$/;

/** A type: a class and a kind, such as `ev/event`. */
export function isType(text: string): boolean {
  return TYPE.test(text);
}

// ------------------------------------------------------------------- keys

const KEY = /^[A-Za-z0-9._:~-]{1,512}$/;

export function isKey(text: string): boolean {
  return KEY.test(text) && text !== "." && text !== "..";
}

const KEY_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** A fresh random key: 16 characters from a-z and 2-7, as path.md suggests. */
export function randomKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += KEY_ALPHABET[b & 31];
  return out;
}

// ------------------------------------------------------------------- DIDs

const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/;
const DID_MAX = 2048;

/** Generic DID syntax, whatever the method. */
export function isDid(text: string): boolean {
  return text.length <= DID_MAX && DID.test(text);
}

const DID_ZU = /^did:zu:[a-z2-7]{24}$/;

export interface DidOptions {
  /** Allow `did:web:localhost` and a localhost port, for tests and development only. */
  dev?: boolean;
}

/** A DID of a method Zu accepts: `did:zu`, or a hostname-level `did:web`. */
export function isAcceptedDid(text: string, options: DidOptions = {}): boolean {
  if (DID_ZU.test(text)) return true;
  if (!text.startsWith("did:web:") || !isDid(text)) return false;
  const host = text.slice("did:web:".length);
  if (options.dev && /^localhost(%3A[0-9]{1,5})?$/.test(host)) return true;
  // hostname only: no path (":"), no port, handle syntax, and lowercase,
  // since did.md says DIDs with invalid casing are rejected
  return !host.includes(":") && !host.includes("%") && isHandle(host) && host === host.toLowerCase();
}

// ---------------------------------------------------------------- handles

const HANDLE = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

/** Handle syntax. Case is allowed here; normalize with normalizeHandle. */
export function isHandle(text: string): boolean {
  return text.length <= 253 && HANDLE.test(text);
}

export function normalizeHandle(text: string): string {
  return text.toLowerCase();
}

// ------------------------------------------------------------- zu:// URIs

export interface ZuUri {
  /** A DID or a handle; the individual. */
  authority: string;
  type?: string;
  key?: string;
}

const URI_MAX = 8 * 1024;

/**
 * Reads a `zu://` URI. The URI must already be normalized: lowercase handle and
 * type, no needless escapes, no trailing slash, no query or fragment.
 */
export function parseZuUri(text: string): ZuUri {
  if (text.length > URI_MAX) throw new Error("zu:// URI longer than 8 KiB");
  if (!text.startsWith("zu://")) throw new Error("a zu:// URI starts with zu://");
  if (/[?#]/.test(text)) throw new Error("query and fragment are not supported");
  const segments = text.slice("zu://".length).split("/");
  const authority = segments[0] ?? "";
  if (isDid(authority)) {
    // fine as it is; DIDs are case-sensitive
  } else if (isHandle(authority)) {
    if (authority !== normalizeHandle(authority)) throw new Error("handle in a zu:// URI is lowercase");
  } else {
    throw new Error(`authority is neither a DID nor a handle: ${JSON.stringify(authority)}`);
  }
  if (segments.length === 1) return { authority };
  if (segments.length !== 3 && segments.length !== 4) {
    throw new Error("a path is a type (class/kind), or a type and a key");
  }
  const type = `${segments[1]}/${segments[2]}`;
  if (!isType(type)) throw new Error(`not a type: ${JSON.stringify(type)}`);
  if (segments.length === 3) return { authority, type };
  const key = segments[3] as string;
  if (!isKey(key)) throw new Error(`not a key: ${JSON.stringify(key)}`);
  return { authority, type, key };
}

export function formatZuUri(uri: ZuUri): string {
  if (uri.key !== undefined && uri.type === undefined) throw new Error("a URI with a key also has a type");
  let out = `zu://${uri.authority}`;
  if (uri.type !== undefined) out += `/${uri.type}`;
  if (uri.key !== undefined) out += `/${uri.key}`;
  parseZuUri(out);
  return out;
}
