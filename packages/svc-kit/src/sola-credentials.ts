import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Account {
  id: string;
  name: string;
  address?: string;
}

/** What the host keeps about the city's account: in a file only the host reads. */
export interface Credentials {
  token: string;
  account: Account;
  at: number;
  broken: boolean;
  /** Hex-encoded 32-byte secp256k1 private key for SIWE auto-renewal; absent on legacy email-code credentials. */
  walletKey?: string;
  /** JWT expiration timestamp in ms since 1970, when decoded from the token. */
  exp?: number;
}

export interface CredentialStore {
  read(): Credentials | undefined;
  write(c: Credentials | undefined): void;
}

/** The city's credentials in `<dir>/<city>.json`, mode 0600. */
export function fileCredentials(dir: string, city: string): CredentialStore {
  const file = join(dir, `${city.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
  return {
    read() {
      if (!existsSync(file)) return undefined;
      try {
        return JSON.parse(readFileSync(file, "utf8")) as Credentials;
      } catch {
        return undefined;
      }
    },
    write(c) {
      if (c === undefined) {
        rmSync(file, { force: true });
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file, `${JSON.stringify(c)}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
    },
  };
}

/** The city's Social Layer login as the host keeps it: `<root>/sola/<city>.json`, `root` being the records row's data folder. */
export function solaCredentials(root: string, city: string): CredentialStore {
  return fileCredentials(join(root, "sola"), city);
}
