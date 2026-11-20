// A record as data, written as JSON with its keys, strings, numbers, true,
// false and null, DIDs and 64-digit fingerprints each in its class (V0.2's
// lib/json.js highlight), as React nodes: the text is React's, never HTML.

import type { ReactNode } from "react";

const QUOTE = '"';
const TOKEN = /("(?:\\u[0-9a-fA-F]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

/** A string's token: a DID in three parts (did, method, key), a 64-digit fingerprint, or the string. */
function stringToken(raw: string, key: number): ReactNode {
  const inner = raw.slice(1, -1);
  const did = /^did:([a-z0-9]+):(.+)$/.exec(inner);
  if (did) {
    return (
      <span key={key} className="j-s">
        {QUOTE}
        <span className="j-did">did</span>
        {":"}
        <span className="j-method">{did[1]}</span>
        {":"}
        <span className="j-key">{did[2]}</span>
        {QUOTE}
      </span>
    );
  }
  if (/^[0-9a-f]{64}$/.test(inner)) {
    return (
      <span key={key} className="j-s">
        {QUOTE}
        <span className="j-id">{inner}</span>
        {QUOTE}
      </span>
    );
  }
  return (
    <span key={key} className="j-s">
      {raw}
    </span>
  );
}

/** `value` as JSON, two spaces deep, each token in its class. */
export function jsonNodes(value: unknown): ReactNode[] {
  const text = JSON.stringify(value, null, 2) ?? "undefined";
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const [whole, str, colon, word, num] = m;
    if (str !== undefined && colon !== undefined) {
      out.push(
        <span key={at} className="j-k">
          {str}
        </span>,
        colon,
      );
    } else if (str !== undefined) out.push(stringToken(str, at));
    else if (word !== undefined) {
      out.push(
        <span key={at} className="j-b">
          {word}
        </span>,
      );
    } else {
      out.push(
        <span key={at} className="j-n">
          {num}
        </span>,
      );
    }
    last = at + whole.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
