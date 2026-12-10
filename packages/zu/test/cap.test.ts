import { describe, expect, test } from "vitest";
import {
  CAP_GRANT_TYPE,
  decode,
  ed25519DidKeyToMultikey,
  encode,
  fromHex,
  multikeyToDidKey,
  parsePassGrant,
  passAllowsCall,
  secretKeySigner,
} from "../src/index.ts";

const holder = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const HOLDER_DID = multikeyToDidKey(holder.pub);
const SECP256K1_DID_KEY = "did:key:zQ3shZc2QzApp2oymGvQbzP8eKheVshBHbU4ZYjeXqwSKEn6N";

describe("did:key multikey helpers and cap/grant pass validation", () => {
  test("converts between Ed25519 multikey and did:key and rejects other keys", () => {
    expect(CAP_GRANT_TYPE).toBe("cap/grant");
    expect(HOLDER_DID.startsWith("did:key:z6Mk")).toBe(true);
    expect(ed25519DidKeyToMultikey(HOLDER_DID)).toBe(holder.pub);
    expect(ed25519DidKeyToMultikey(SECP256K1_DID_KEY)).toBeUndefined();
    expect(ed25519DidKeyToMultikey("did:zu:ewvi7nxzyoun6zhxrhs64oiz")).toBeUndefined();
    expect(ed25519DidKeyToMultikey("did:key:")).toBeUndefined();
    expect(ed25519DidKeyToMultikey("did:key:zBad")).toBeUndefined();
    expect(() => multikeyToDidKey("zQ3shZc2QzApp2oymGvQbzP8eKheVshBHbU4ZYjeXqwSKEn6N")).toThrow();
    expect(() => multikeyToDidKey("not-a-multikey")).toThrow();
  });

  test("parses valid cap/grant bodies with exact calls, service wildcards, and optional integer end", () => {
    const withEnd = decode(
      encode({
        who: HOLDER_DID,
        can: ["stt/start", "stt/get", "llm/*"],
        end: 1_797_120_000_000,
      }),
    );
    const parsed = parsePassGrant(withEnd);
    expect(parsed).toEqual({
      who: HOLDER_DID,
      can: ["stt/start", "stt/get", "llm/*"],
      end: 1_797_120_000_000,
    });

    const withoutEnd = parsePassGrant({ who: HOLDER_DID, can: ["stt/*"] });
    expect(withoutEnd).toEqual({ who: HOLDER_DID, can: ["stt/*"] });

    const bigintEnd = parsePassGrant({ who: HOLDER_DID, can: ["stt/start"], end: 1_797_120_000_000n });
    expect(bigintEnd).toEqual({ who: HOLDER_DID, can: ["stt/start"], end: 1_797_120_000_000 });
  });

  test("rejects malformed cap/grant bodies", () => {
    expect(typeof parsePassGrant(null)).toBe("string");
    expect(typeof parsePassGrant(["stt/start"])).toBe("string");
    expect(typeof parsePassGrant({ who: "did:zu:ewvi7nxzyoun6zhxrhs64oiz", can: ["stt/start"] })).toBe("string");
    expect(typeof parsePassGrant({ who: SECP256K1_DID_KEY, can: ["stt/start"] })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: [] })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["*"] })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["*/*"] })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["stt/"] })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["/start"] })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["1stt/start"] })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["STT/start"] })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["stt/start/extra"] })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["stt.start"] })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["stt/start"], end: null })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["stt/start"], end: "1797120000000" })).toBe("string");
    expect(typeof parsePassGrant({ who: HOLDER_DID, can: ["stt/start"], end: 1.5 })).toBe("string");
  });

  test("passAllowsCall matches exact calls and service wildcards only", () => {
    const pass = { who: HOLDER_DID, can: ["stt/start", "llm/*"] };
    expect(passAllowsCall(pass, "stt", "start")).toBe(true);
    expect(passAllowsCall(pass, "stt", "get")).toBe(false);
    expect(passAllowsCall(pass, "llm", "chat")).toBe(true);
    expect(passAllowsCall(pass, "llm", "embed")).toBe(true);
    expect(passAllowsCall(pass, "llm", "*")).toBe(false);
    expect(passAllowsCall(pass, "tts", "start")).toBe(false);
  });
});
