// Which addresses a city's service may fetch for an asker: only http(s) URLs,
// and only hosts on the public internet. link checks every redirect with
// these, and shot's gate every connection its browser makes.

import { isIP } from "node:net";

function v4(ip: string): number[] {
  return ip.split(".").map(Number);
}

/** Whether an IP address is on the public internet: not private, loopback, link-local, shared, reserved or multicast. */
export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const [a = 0, b = 0, c = 0] = v4(ip);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (kind === 6) {
    const lower = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped?.[1]) return isPublicAddress(mapped[1]);
    // Only global unicast, 2000::/3, and not documentation (2001:db8::/32) or 6to4 (2002::/16), which can wrap a private IPv4.
    const first = Number.parseInt(lower.split(":")[0] || "0", 16);
    if (first < 0x2000 || first > 0x3fff) return false;
    if (lower.startsWith("2001:db8:") || lower.startsWith("2002:")) return false;
    return true;
  }
  return false;
}

/** An http(s) URL of at most 2000 characters, or undefined. */
export function checkUrl(text: string): URL | undefined {
  if (text.length < 1 || text.length > 2000 || !/^https?:\/\//i.test(text)) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}
