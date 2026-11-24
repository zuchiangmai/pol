// 使用恢复密钥登录 on a new or wiped device: the person gives their account
// (the DID, a handle or a name that names it, or the password manager's
// 「handle · DID」) and the recovery key from their
// password manager. A new signing key is made here and rotated in with the
// recovery key (recovery.ts): the identity's other devices stop, and are
// linked again from this one. Nothing is sent anywhere but the directory, and
// the key never goes into an address.

import { domain } from "@pol/locale/words";
import type { Held } from "./keys.ts";
import { type RecoverEnv, readRecoveryKey, recover } from "./recovery.ts";

const tId = domain("pol-identity");

/** What is wrong with what was filled in, before anything is asked. */
export type RecoverCheck = "no-key" | "bad-key" | "no-account";

export interface RecoverModelEnv extends RecoverEnv {
  /** The DID a handle names; undefined when it names none. */
  readonly resolveName: (handle: string) => Promise<string | undefined>;
  /** Keeps the keys on this device and unlocks them. */
  readonly keep: (held: Held) => Promise<void>;
}

export interface RecoverModel {
  /** The key is checked first, as it is the one that cannot be read back; undefined when both are filled in. */
  check(account: string, key: string): RecoverCheck | undefined;
  /** The DID the account names (itself when it is one); undefined when no identity has that handle. */
  find(account: string): Promise<string | undefined>;
  /** Logs in: resolves once the keys are kept here; rejects with what went wrong. */
  recover(account: string, key: string): Promise<void>;
}

/**
 * What the account filled in names: the DID when it holds one (the password manager files the key under
 * 「logan.zuchiangmai.com · did:zu:…」, so a renamed person still comes back), else the handle or the name, without a
 * zu:// or an @ before it, lowercase.
 */
export function accountOf(account: string): string {
  const did = /did:[a-z0-9]+:[A-Za-z0-9._:%-]+/.exec(account)?.[0];
  if (did) return did;
  return account
    .trim()
    .replace(/^zu:\/\//i, "")
    .replace(/^@/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

export function recoverModel(env: RecoverModelEnv): RecoverModel {
  const find = async (account: string): Promise<string | undefined> => {
    const said = accountOf(account);
    return said.startsWith("did:") ? said : await env.resolveName(said);
  };
  return {
    find,
    check(account, key) {
      if (!readRecoveryKey(key)) return key.trim() === "" ? "no-key" : "bad-key";
      return account.trim() === "" ? "no-account" : undefined;
    },
    async recover(account, key) {
      const rotation = readRecoveryKey(key);
      if (!rotation) throw new Error("not a recovery key");
      try {
        const did = await find(account);
        if (!did) throw new Error(tId("找不到这个句柄的身份"));
        await env.keep(await recover(did, rotation, env));
      } finally {
        rotation.secret.fill(0);
      }
    },
  };
}
