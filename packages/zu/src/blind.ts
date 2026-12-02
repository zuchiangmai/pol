import { ristretto255_oprf } from "@noble/curves/ed25519.js";

/** Byte length of a Ristretto255 POPRF key or group element. */
export const BLIND_POINT_LENGTH = 32;
/** Byte length of an RFC 9497 Ristretto255-SHA512 POPRF DLEQ proof. */
export const BLIND_PROOF_LENGTH = 64;
/** Byte length of a finalized RFC 9497 Ristretto255-SHA512 POPRF token. */
export const BLIND_TOKEN_LENGTH = 64;

/** Server keypair for RFC 9497 Ristretto255 POPRF blind passes. */
export interface BlindKeyPair {
  readonly secretKey: Uint8Array;
  readonly publicKey: Uint8Array;
}

/** Client blind state kept locally until `blindFinalize` succeeds. */
export interface BlindRequest {
  readonly blind: Uint8Array;
  readonly blinded: Uint8Array;
  readonly tweakedKey: Uint8Array;
}

/** Server blind evaluation and DLEQ proof returned to the client. */
export interface BlindEvaluation {
  readonly evaluated: Uint8Array;
  readonly proof: Uint8Array;
}

const encoder = new TextEncoder();
const domainInfo = (scope: string): Uint8Array => encoder.encode(`pol:live:v1:${scope}`);

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

const asRng = (randomBytes?: (count: number) => Uint8Array): ((bytesLength?: number) => Uint8Array<ArrayBuffer>) | undefined =>
  randomBytes ? (bytesLength = 32) => new Uint8Array(randomBytes(bytesLength)) : undefined;

/** Generates a server POPRF keypair for issuing blind event passes. */
export function blindKeyPair(): BlindKeyPair {
  const pair = ristretto255_oprf.poprf(new Uint8Array()).generateKeyPair();
  return { secretKey: pair.secretKey, publicKey: pair.publicKey };
}

/** Blinds a 32-byte alias public key under `scope` against the server's `serverPublicKey`. */
export function blindStart(
  scope: string,
  aliasPublicKey: Uint8Array,
  serverPublicKey: Uint8Array,
  randomBytes?: (count: number) => Uint8Array,
): BlindRequest {
  if (aliasPublicKey.length !== BLIND_POINT_LENGTH) throw new Error("alias public key must be 32 bytes");
  if (serverPublicKey.length !== BLIND_POINT_LENGTH) throw new Error("server public key must be 32 bytes");
  const poprf = ristretto255_oprf.poprf(domainInfo(scope));
  const out = poprf.blind(aliasPublicKey, serverPublicKey, asRng(randomBytes));
  return { blind: out.blind, blinded: out.blinded, tweakedKey: out.tweakedKey };
}

/** Server-side blind evaluation with DLEQ proof bound to `scope`. */
export function blindIssue(
  scope: string,
  serverSecretKey: Uint8Array,
  blinded: Uint8Array,
  randomBytes?: (count: number) => Uint8Array,
): BlindEvaluation {
  if (serverSecretKey.length !== BLIND_POINT_LENGTH) throw new Error("server secret key must be 32 bytes");
  if (blinded.length !== BLIND_POINT_LENGTH) throw new Error("blinded element must be 32 bytes");
  const poprf = ristretto255_oprf.poprf(domainInfo(scope));
  const out = poprf.blindEvaluate(serverSecretKey, blinded, asRng(randomBytes));
  return { evaluated: out.evaluated, proof: out.proof };
}

/** Client-side DLEQ proof verification and unblinding; throws if the proof is invalid. */
export function blindFinalize(scope: string, aliasPublicKey: Uint8Array, request: BlindRequest, evaluation: BlindEvaluation): Uint8Array {
  if (aliasPublicKey.length !== BLIND_POINT_LENGTH) throw new Error("alias public key must be 32 bytes");
  if (evaluation.evaluated.length !== BLIND_POINT_LENGTH) throw new Error("evaluated element must be 32 bytes");
  if (evaluation.proof.length !== BLIND_PROOF_LENGTH) throw new Error("DLEQ proof must be 64 bytes");
  const poprf = ristretto255_oprf.poprf(domainInfo(scope));
  return poprf.finalize(aliasPublicKey, request.blind, evaluation.evaluated, request.blinded, evaluation.proof, request.tweakedKey);
}

/** Constant-time server-side verification that `token` is the valid POPRF output for `(scope, aliasPublicKey)`. */
export function blindVerify(scope: string, serverSecretKey: Uint8Array, aliasPublicKey: Uint8Array, token: Uint8Array): boolean {
  if (
    serverSecretKey.length !== BLIND_POINT_LENGTH ||
    aliasPublicKey.length !== BLIND_POINT_LENGTH ||
    token.length !== BLIND_TOKEN_LENGTH
  ) {
    return false;
  }
  try {
    const poprf = ristretto255_oprf.poprf(domainInfo(scope));
    const expected = poprf.evaluate(serverSecretKey, aliasPublicKey);
    return constantTimeEqual(expected, token);
  } catch {
    return false;
  }
}
