import { domain } from "@pol/locale/words";
import { randomSecretKey } from "@pol/zu";
import type { Held } from "./keys.ts";
import { type RecoverEnv, readRecoveryKey, recover } from "./recovery.ts";

const tId = domain("pol-identity");

export type RecoverCheck = "no-key" | "bad-key" | "no-account";

interface RecoverModelEnv extends RecoverEnv {
  readonly resolveName: (handle: string) => Promise<string | undefined>;
  readonly keep: (held: Held) => Promise<void>;
}

export interface RecoverModel {
  check(account: string, key: string): RecoverCheck | undefined;
  find(account: string): Promise<string | undefined>;
  recover(account: string, key: string): Promise<void>;
}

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

interface PendingRecoveryDevice {
  readonly did: string;
  readonly secret: Uint8Array;
}

export function recoverModel(env: RecoverModelEnv): RecoverModel {
  let pendingDevice: PendingRecoveryDevice | undefined;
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
        if (!did) throw new Error(tId("No identity has this handle"));
        if (pendingDevice?.did !== did) {
          pendingDevice = { did, secret: (env.newSecret ?? randomSecretKey)() };
        }
        const deviceSecret = pendingDevice.secret;
        await env.keep(await recover(did, rotation, { ...env, newSecret: () => deviceSecret }));
        pendingDevice = undefined;
      } finally {
        rotation.secret.fill(0);
      }
    },
  };
}
