import { describe, expect, test } from "vitest";
import {
  BLIND_POINT_LENGTH,
  BLIND_PROOF_LENGTH,
  BLIND_TOKEN_LENGTH,
  blindFinalize,
  blindIssue,
  blindKeyPair,
  blindStart,
  blindVerify,
} from "../src/blind.ts";
import { encode, publicKeyOf, randomSecretKey, signBytes, verify } from "../src/index.ts";

describe("POPRF blind pass primitives", () => {
  test("issues, finalizes, and verifies a blind alias pass bound to an event scope", () => {
    const server = blindKeyPair();
    expect(server.secretKey).toHaveLength(BLIND_POINT_LENGTH);
    expect(server.publicKey).toHaveLength(BLIND_POINT_LENGTH);

    const aliasSk = randomSecretKey();
    const aliasPub = publicKeyOf(aliasSk);
    const scope = "did:zu:host~ev1";

    const req = blindStart(scope, aliasPub, server.publicKey);
    expect(req.blinded).toHaveLength(BLIND_POINT_LENGTH);

    const evalOut = blindIssue(scope, server.secretKey, req.blinded);
    expect(evalOut.evaluated).toHaveLength(BLIND_POINT_LENGTH);
    expect(evalOut.proof).toHaveLength(BLIND_PROOF_LENGTH);

    const token = blindFinalize(scope, aliasPub, req, evalOut);
    expect(token).toHaveLength(BLIND_TOKEN_LENGTH);

    expect(blindVerify(scope, server.secretKey, aliasPub, token)).toBe(true);
    expect(blindVerify("did:zu:host~ev2", server.secretKey, aliasPub, token)).toBe(false);
    expect(blindVerify(scope, server.secretKey, publicKeyOf(randomSecretKey()), token)).toBe(false);

    const tampered = token.slice();
    tampered[0] = (tampered[0] as number) ^ 0xff;
    expect(blindVerify(scope, server.secretKey, aliasPub, tampered)).toBe(false);
  });

  test("client rejects DLEQ proof produced by a mismatched server key", () => {
    const honest = blindKeyPair();
    const rogue = blindKeyPair();
    const aliasPub = publicKeyOf(randomSecretKey());
    const scope = "did:zu:host~ev1";

    const req = blindStart(scope, aliasPub, honest.publicKey);
    const badEval = blindIssue(scope, rogue.secretKey, req.blinded);
    expect(() => blindFinalize(scope, aliasPub, req, badEval)).toThrow();
  });

  test("signs and verifies DRISL blind actions under the alias key", () => {
    const aliasSk = randomSecretKey();
    const aliasPub = publicKeyOf(aliasSk);
    const action = { $type: "live/anon-say", event: "did:zu:host~ev1", key: "k1", text: "anonymous thought" };
    const sig = signBytes(aliasSk, encode(action));

    expect(verify(aliasPub, encode(action), sig)).toBe(true);
    expect(verify(aliasPub, encode({ ...action, text: "tampered" }), sig)).toBe(false);
    expect(verify(publicKeyOf(randomSecretKey()), encode(action), sig)).toBe(false);
  });
});
