import { describe, expect, it } from "vitest";
import { hpkeOpen, hpkeSeal } from "../../../src/views/health/lib/health/proto/hpke.ts";

const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/* RFC 9180 appendix A.1.1 (DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM), base mode, sequence number 0.
   Copied from https://www.rfc-editor.org/rfc/rfc9180.txt, not from memory. */
const rfc = {
  info: hex("4f6465206f6e2061204772656369616e2055726e"),
  skEm: hex("52c4a758a802cd8b936eceea314432798d5baf2d7e9235dc084ab1b9cfa2f736"),
  pkRm: hex("3948cfe0ad1ddb695d780e59077195da6c56506b027329794ab02bca80815c4d"),
  skRm: hex("4612c550263fc8ad58375df3f557aac531d26850903e55a9f23f21d8534e8ac8"),
  enc: "37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431",
  pt: hex("4265617574792069732074727574682c20747275746820626561757479"),
  aad: hex("436f756e742d30"),
  ct: "f938558b5d72f1a23810b4be2ab4f84331acc02fc97babc53a52ae8218a355a96d8770ac83d07bea87e13c512a",
};

describe("HPKE base mode (RFC 9180)", () => {
  it("reproduces the RFC 9180 A.1.1 encryption", async () => {
    const sealed = await hpkeSeal(rfc.pkRm, rfc.pt, { info: rfc.info, aad: rfc.aad, ephemeralSecret: rfc.skEm });
    expect(toHex(sealed.enc)).toBe(rfc.enc);
    expect(toHex(sealed.ct)).toBe(rfc.ct);
  });

  it("opens the RFC 9180 A.1.1 ciphertext", async () => {
    const pt = await hpkeOpen(rfc.skRm, hex(rfc.enc), hex(rfc.ct), { info: rfc.info, aad: rfc.aad });
    expect(toHex(pt as Uint8Array)).toBe(toHex(rfc.pt));
  });

  const info = new TextEncoder().encode("sibian-health-1");
  it("round-trips with the protocol's info and empty AAD, using a fresh key each time", async () => {
    const a = await hpkeSeal(rfc.pkRm, rfc.pt, { info });
    const b = await hpkeSeal(rfc.pkRm, rfc.pt, { info });
    expect(toHex(a.enc)).not.toBe(toHex(b.enc));
    expect(toHex((await hpkeOpen(rfc.skRm, a.enc, a.ct, { info })) as Uint8Array)).toBe(toHex(rfc.pt));
  });

  it("fails on a truncated enc, a flipped ciphertext bit, a wrong key, wrong info or wrong aad", async () => {
    const s = await hpkeSeal(rfc.pkRm, rfc.pt, { info });
    const flip = s.ct.slice();
    flip[3] = (flip[3] as number) ^ 1;
    expect(await hpkeOpen(rfc.skRm, s.enc.slice(0, 31), s.ct, { info })).toBeNull();
    expect(await hpkeOpen(rfc.skRm, s.enc, flip, { info })).toBeNull();
    expect(await hpkeOpen(rfc.skEm, s.enc, s.ct, { info })).toBeNull();
    expect(await hpkeOpen(rfc.skRm, s.enc, s.ct, { info: rfc.info })).toBeNull();
    expect(await hpkeOpen(rfc.skRm, s.enc, s.ct, { info, aad: rfc.aad })).toBeNull();
  });
});
