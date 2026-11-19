// For a view's test: an `os` that answers everything a view may ask (os.ts),
// with nothing behind it. A test gives only the members it looks at; a member
// added to ViewOs later is answered here and breaks no test.

import type { OsCity, ViewOs } from "./os.ts";

const none = (): (() => void) => () => {};

/** A city in V0.2's shape with nobody in it; a test spreads its own fields over it. */
export const EMPTY_CITY: OsCity = {
  id: "did:zu:city",
  name: "测试城",
  about: "",
  founder: "",
  at: 0,
  home: "",
  logo: "",
  members: new Set(),
  count: 0,
  pending: 0,
  founded: false,
  steward: false,
  visa: false,
  inviter: false,
  applied: false,
  declined: null,
  member: false,
  visiting: true,
  role: "",
  manages: false,
  delisted: new Set(),
  featured: "",
  defaults: [],
  pins: new Map(),
  apps: new Map(),
};

export function standInOs(over: Partial<Omit<ViewOs, "city">> & { readonly city?: Partial<ViewOs["city"]> } = {}): ViewOs {
  const { city, ...rest } = over;
  return {
    app: "app",
    manifest: { id: "app", name: "app", reads: [], frame: "own" },
    me: () => ({ id: "did:zu:me", name: "me" }),
    name: (did, fallback) => fallback ?? did,
    who: (did) => did,
    seat: () => null,
    title: () => "app",
    toast: () => {},
    go: () => {},
    sheet: () => () => {},
    file: async () => undefined,
    onBatch: none,
    versionOf: () => 0,
    circle: { on: none },
    waiting: () => {},
    unread: () => {},
    ...rest,
    city: {
      now: () => null,
      list: () => [],
      go: () => {},
      ready: () => true,
      watch: none,
      on: none,
      get: () => null,
      role: () => "",
      can: () => false,
      members: () => [],
      count: () => 0,
      seats: () => [],
      all: () => new Map(),
      programs: () => [],
      host: () => null,
      tag: () => "",
      key: () => null,
      keyNow: async () => null,
      recheck: async () => null,
      differ: () => {},
      ...city,
    },
  };
}
