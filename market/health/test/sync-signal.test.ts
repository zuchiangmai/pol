// pol: LAN sync signalling (src/client/lib/health/sync/signal.ts), as the desktop's health-proto/src/lan.rs tests it:
// day keys and rids rotating at UTC midnight, only the same account and day opening a message, the checks on receipt,
// only private host candidates kept. Every value is invented.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Body,
  base32,
  dayOf,
  daysAt,
  hostOnly,
  Inbox,
  open,
  privateAddress,
  type Signal,
  seal,
  utcDay,
} from "../src/client/lib/health/sync/signal.ts";
import { b64url } from "../src/client/lib/sig.ts";

const AMK = new Uint8Array(32).fill(7);
const ME = "00000000000000000000000000000001";
const PEER = "00000000000000000000000000000002";
const T = 1_795_000_000_000;
const enc = new TextEncoder();

const sig = (id: string, from: string, t: number, body: Body): Signal => ({ v: 1, t, id, from, ...body });
const sealed = async (d: Awaited<ReturnType<typeof dayOf>>, s: Signal) =>
  seal(d, enc.encode(JSON.stringify(s)), new Uint8Array(12).fill(1));

const V = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "lan", "lan.json"), "utf8")) as {
  amk_hex: string;
  day: string;
  rid: string;
  next_day_rid: string;
  seal: { ct: string; nonce_hex: string; plain: string };
  days_at: { now_ms: number; days: string[] }[];
  host_only: { sdp: string; kept: string };
};
const unhex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => Number.parseInt(x, 16));

describe("LAN sync signalling vectors shared with the desktop app", () => {
  it("the day's rid, a sealed message, the days polled and the candidates kept match the desktop's bytes", async () => {
    const amk = unhex(V.amk_hex);
    const d = await dayOf(amk, V.day);
    expect(d.rid).toBe(V.rid);
    expect((await dayOf(amk, "2026-11-19")).rid).toBe(V.next_day_rid);
    expect(await seal(d, enc.encode(V.seal.plain), unhex(V.seal.nonce_hex))).toBe(V.seal.ct);
    expect(new TextDecoder().decode((await open(d, V.seal.ct)) as Uint8Array)).toBe(V.seal.plain);
    for (const x of V.days_at) expect(daysAt(x.now_ms), String(x.now_ms)).toEqual(x.days);
    expect(hostOnly(V.host_only.sdp)).toBe(V.host_only.kept);
  });
});

describe("LAN sync signalling", () => {
  it("days rotate at UTC midnight with an overlap", async () => {
    expect(utcDay(0)).toBe("1970-01-01");
    expect(utcDay(951_782_400_000)).toBe("2000-02-29");
    const midnight = 1_795_046_400_000;
    expect([utcDay(midnight), utcDay(midnight - 1)]).toEqual(["2026-11-19", "2026-11-18"]);
    expect(daysAt(midnight + 5 * 60_000)).toEqual(["2026-11-19", "2026-11-18"]);
    expect(daysAt(midnight - 60_000)).toEqual(["2026-11-18", "2026-11-19"]);
    expect(daysAt(midnight + 3_600_000)).toEqual(["2026-11-19"]);
    const [a, b] = [await dayOf(AMK, "2026-11-18"), await dayOf(AMK, "2026-11-19")];
    expect(a.rid).toMatch(/^[a-z2-7]{26}$/);
    expect(a.rid).not.toBe(b.rid);
    /* RFC 4648 test vectors */
    expect(["", "f", "fo", "foo", "foob", "fooba", "foobar"].map((s) => base32(enc.encode(s)))).toEqual([
      "",
      "MY",
      "MZXQ",
      "MZXW6",
      "MZXW6YQ",
      "MZXW6YTB",
      "MZXW6YTBOI",
    ]);
  });

  it("only the same account and day opens a message", async () => {
    const d = await dayOf(AMK, "2026-11-18");
    const ct = await seal(d, enc.encode("{}"), new Uint8Array(12).fill(3));
    expect(new TextDecoder().decode((await open(d, ct)) as Uint8Array)).toBe("{}");
    expect(await open(await dayOf(new Uint8Array(32).fill(8), "2026-11-18"), ct)).toBeNull();
    expect(await open(await dayOf(AMK, "2026-11-19"), ct)).toBeNull();
    expect(await open(d, "not base64!")).toBeNull();
    expect(await open(d, b64url(new Uint8Array(9000)))).toBeNull();
  });

  it("checks on receipt: replay, skew, its own, not for it, an answer only to its own offer", async () => {
    const d = await dayOf(AMK, "2026-11-18");
    const inbox = new Inbox();
    const hello = sig("h1", PEER, T, { type: "hello", name: "Mac", proto: [1] });
    expect(await inbox.receive([d], await sealed(d, hello), ME, T)).toMatchObject({ type: "hello", name: "Mac" });
    expect(await inbox.receive([d], await sealed(d, hello), ME, T)).toBe("replay");
    expect(await inbox.receive([d], await sealed(d, sig("h2", PEER, T - 121_000, { type: "hello", name: "", proto: [1] })), ME, T)).toBe(
      "skew",
    );
    expect(await inbox.receive([d], await sealed(d, sig("h3", ME, T, { type: "hello", name: "", proto: [1] })), ME, T)).toBe("mine");
    expect(await inbox.receive([d], await sealed(d, sig("o1", PEER, T, { type: "offer", to: "f".repeat(32), sdp: "" })), ME, T)).toBe(
      "not_for_me",
    );
    const ans = (id: string) => sig(id, PEER, T, { type: "answer", to: ME, re: "o9", sdp: "" });
    expect(await inbox.receive([d], await sealed(d, ans("a1")), ME, T)).toBe("unknown_offer");
    inbox.sentOffer("o9", PEER, T);
    expect(await inbox.receive([d], await sealed(d, ans("a2")), ME, T)).toMatchObject({ type: "answer" });
    expect(await inbox.receive([d], "not base64!", ME, T)).toBe("undecryptable");
    /* the previous day's key still opens near midnight */
    const y = await dayOf(AMK, "2026-11-17");
    expect(await inbox.receive([d, y], await sealed(y, sig("h9", PEER, T, { type: "hello", name: "", proto: [1] })), ME, T)).toMatchObject({
      type: "hello",
    });
  });

  it("keeps only private host candidates", () => {
    const sdp =
      "v=0\r\na=candidate:1 1 udp 2122260223 192.168.1.5 50000 typ host\r\n" +
      "a=candidate:2 1 udp 2122260223 8.8.8.8 50001 typ host\r\n" +
      "a=candidate:3 1 udp 1686052607 203.0.113.9 50002 typ srflx raddr 192.168.1.5 rport 50000\r\n" +
      "a=candidate:4 1 udp 2122260223 0b1c2d3e-aaaa.local 50003 typ host\r\n" +
      "a=candidate:5 1 udp 2122260223 fe80::1 50004 typ host\r\na=end\r\n";
    const kept = hostOnly(sdp);
    expect(kept).toContain("192.168.1.5 50000 typ host");
    expect(kept).toContain(".local 50003");
    expect(kept).toContain("fe80::1");
    expect(kept).not.toContain("8.8.8.8");
    expect(kept).not.toContain("srflx");
    expect(kept.startsWith("v=0\r\n") && kept.endsWith("a=end\r\n")).toBe(true);
    for (const a of ["10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.0.1", "169.254.1.1", "127.0.0.1", "::1", "fd00::1", "fe80::abcd"])
      expect(privateAddress(a), a).toBe(true);
    for (const a of ["172.32.0.1", "8.8.8.8", "100.64.0.1", "2001:db8::1", "010.0.0.1", "host"]) expect(privateAddress(a), a).toBe(false);
  });
});
