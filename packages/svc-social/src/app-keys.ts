// The city's own application credentials on the social platforms (zumind 0179): X's client id and secret,
// Instagram's app id and secret, Farcaster's Neynar API key; Bluesky needs none. Coordinators set them in 大使馆;
// the host keeps them as it keeps the city's other keys (svc-kit cityKeys: `<root>/svc-keys/<city>.json`, mode
// 0600), one entry per value, named `<platform>.<name>` as svc-echo names its several keys `echo.<provider>`. They
// never go into records or call answers. A value the city has wins over the host's environment variable; clearing
// it goes back to that.

import type { SocialPlatform } from "@pol/contract/svc/social";
import { KeyState, type KeyStore } from "@pol/svc-kit";
import type { AdapterEnv } from "./adapters.ts";

/** The credentials each platform's application needs, by the name the `key` call takes. */
export const APP_KEY_NAMES = {
  x: ["clientId", "clientSecret"],
  ins: ["appId", "appSecret"],
  farcaster: ["apiKey"],
  bsky: [],
} as const satisfies Readonly<Record<SocialPlatform, readonly string[]>>;

/** Where one credential is kept among the city's keys. */
export const appKeyEntry = (platform: SocialPlatform, name: string): string => `${platform}.${name}`;

/** One credential as a coordinator reads it: never the value. */
export interface AppKeyReport {
  name: string;
  /** missing, or unknown (set; the host does not try it on its own). */
  key: string;
  from: "city" | "host" | "";
}

export function isAppKeyName(platform: SocialPlatform, name: string): boolean {
  return (APP_KEY_NAMES[platform] as readonly string[]).includes(name);
}

/** The application credentials the city uses on each platform, as they stand now. */
export class SocialAppKeys {
  private readonly states = new Map<string, KeyState>();
  readonly store: KeyStore | undefined;

  /** `env` is the host's own value of a credential, read once, as the other keyed services read theirs. */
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

  /** The state of one credential, by its entry (`x.clientId`); undefined for one no platform has. */
  stateOf(entry: string): KeyState | undefined {
    return this.states.get(entry);
  }

  /** The value in use: the city's own, else the host's. */
  key(platform: SocialPlatform, name: string): string | undefined {
    return this.states.get(appKeyEntry(platform, name))?.key;
  }

  /** Keeps the city's own value, or clears it with undefined, and uses it from now on. */
  set(platform: SocialPlatform, name: string, value: string | undefined): void {
    const state = this.states.get(appKeyEntry(platform, name));
    if (!state) throw new Error(`${platform} has no credential ${name}`);
    if (!this.store) throw new Error("this host keeps no keys for the city");
    this.store.write(appKeyEntry(platform, name), value);
    state.setOwn(value);
  }

  /** Whether the city has set any of the platform's credentials itself. */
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

/** The adapters' environment with each credential read from `keys` at the moment a call uses it. */
export function liveAdapterEnv(
  base: Omit<AdapterEnv, "xClientId" | "xClientSecret" | "insAppId" | "insAppSecret" | "neynarApiKey">,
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
    get neynarApiKey() {
      return keys.key("farcaster", "apiKey");
    },
  };
}
