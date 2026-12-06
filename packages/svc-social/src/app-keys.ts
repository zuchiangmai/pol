import type { SocialPlatform } from "@pol/contract/svc/social";
import { KeyState, type KeyStore } from "@pol/svc-kit";
import type { AdapterEnv } from "./adapters.ts";

export const APP_KEY_NAMES = {
  x: ["clientId", "clientSecret"],
  ins: ["configId", "appId", "appSecret"],
  fb: ["appId", "appSecret"],
  threads: ["appId", "appSecret"],
  farcaster: ["apiKey"],
  bsky: [],
} as const satisfies Readonly<Record<SocialPlatform, readonly string[]>>;

export const appKeyEntry = (platform: SocialPlatform, name: string): string => `${platform}.${name}`;

export interface AppKeyReport {
  name: string;
  key: string;
  from: "city" | "host" | "";
}

export function isAppKeyName(platform: SocialPlatform, name: string): boolean {
  return (APP_KEY_NAMES[platform] as readonly string[]).includes(name);
}

export class SocialAppKeys {
  private readonly states = new Map<string, KeyState>();
  readonly store: KeyStore | undefined;

  constructor(store: KeyStore | undefined, env: (platform: SocialPlatform, name: string) => string | undefined) {
    this.store = store;
    for (const platform of Object.keys(APP_KEY_NAMES) as SocialPlatform[]) {
      for (const name of APP_KEY_NAMES[platform]) {
        const state = new KeyState(env(platform, name));
        state.setOwn(store?.read(appKeyEntry(platform, name)));
        this.states.set(appKeyEntry(platform, name), state);
      }
    }
  }

  stateOf(entry: string): KeyState | undefined {
    return this.states.get(entry);
  }

  key(platform: SocialPlatform, name: string): string | undefined {
    return this.states.get(appKeyEntry(platform, name))?.key;
  }

  set(platform: SocialPlatform, name: string, value: string | undefined): void {
    const state = this.states.get(appKeyEntry(platform, name));
    if (!state) throw new Error(`${platform} has no credential ${name}`);
    if (!this.store) throw new Error("this host keeps no keys for the city");
    this.store.write(appKeyEntry(platform, name), value);
    state.setOwn(value);
  }

  cityHas(platform: SocialPlatform): boolean {
    return APP_KEY_NAMES[platform].some((name) => this.states.get(appKeyEntry(platform, name))?.from === "city");
  }

  report(platform: SocialPlatform): AppKeyReport[] {
    return APP_KEY_NAMES[platform].map((name) => {
      const got = this.states.get(appKeyEntry(platform, name))?.get();
      return { name, key: got?.key ?? "missing", from: got?.from ?? "" };
    });
  }
}

export function liveAdapterEnv(
  base: Omit<
    AdapterEnv,
    | "xClientId"
    | "xClientSecret"
    | "insAppId"
    | "insAppSecret"
    | "insConfigId"
    | "fbAppId"
    | "fbAppSecret"
    | "threadsAppId"
    | "threadsAppSecret"
    | "neynarApiKey"
  >,
  keys: SocialAppKeys,
): AdapterEnv {
  return {
    ...base,
    get xClientId() {
      return keys.key("x", "clientId");
    },
    get xClientSecret() {
      return keys.key("x", "clientSecret");
    },
    get insAppId() {
      return keys.key("ins", "appId");
    },
    get insAppSecret() {
      return keys.key("ins", "appSecret");
    },
    get insConfigId() {
      return keys.key("ins", "configId");
    },
    get fbAppId() {
      return keys.key("fb", "appId");
    },
    get fbAppSecret() {
      return keys.key("fb", "appSecret");
    },
    get threadsAppId() {
      return keys.key("threads", "appId");
    },
    get threadsAppSecret() {
      return keys.key("threads", "appSecret");
    },
    get neynarApiKey() {
      return keys.key("farcaster", "apiKey");
    },
  };
}
