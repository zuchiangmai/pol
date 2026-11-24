// The one set of made-up data 设置's 服务 section is drawn with: each
// screen's HTML is kept in this folder. The city's host is labelled with its
// address, as the kernel labels it; the page says the city's name instead.
// The tests that draw these run with the source words (zh-Hans).

/** The city this page is in. */
export const CITY = { did: "did:zu:zutest", name: "zutest" } as const;

export const HOST = { id: "city", label: "127.0.0.1:8993", kind: "city" } as const;
export const OWN = { id: "ai-own", label: "自己的 AI", kind: "app" } as const;
export const OLLAMA = { id: "ollama", label: "本机 · Ollama", kind: "local" } as const;

/** Each service an app needs: AI from the city or two others, with a choice made for 链接预览; 语音转写 from nobody. */
export const ROWS = [
  { name: "ai", sources: [HOST, OWN, OLLAMA], chosen: undefined, active: "city" },
  { name: "link", sources: [HOST], chosen: "city", active: "city" },
  { name: "stt", sources: [], chosen: undefined, active: undefined },
] as const;

/** The same, with a source for every service. */
export const ALL_WELL = [ROWS[0], ROWS[1]] as const;

/** The typical city-only setup: all services from the city host, no local keys. */
export const CITY_ONLY_ROWS = [
  { name: "ai", sources: [HOST], chosen: undefined, active: "city" },
  { name: "stt", sources: [HOST], chosen: undefined, active: "city" },
  { name: "art", sources: [HOST], chosen: undefined, active: "city" },
  { name: "link", sources: [HOST], chosen: undefined, active: "city" },
] as const;

export const CITY_ONLY_CARDS = [{ source: HOST, services: ["ai", "stt", "art", "link"], keys: [] }] as const;

export const OWN_KEY = { name: "OWN_AI_KEY", secret: true, value: undefined, set: false, hosts: ["api.example.com"] } as const;
export const SET_KEY = { name: "OLLAMA_TOKEN", secret: true, value: undefined, set: true, hosts: [] } as const;
export const MODEL = { name: "OLLAMA_MODEL", secret: false, value: "llama3.2", set: true, hosts: [] } as const;

/** Each source on its card with the keys it may use. */
export const CARDS = [
  { source: HOST, services: ["ai", "link"], keys: [] },
  { source: OWN, services: ["ai"], keys: [OWN_KEY] },
  { source: OLLAMA, services: ["ai"], keys: [SET_KEY, MODEL] },
] as const;

/** Keys no source may use yet. */
export const LOOSE = [
  { name: "OLD_TOKEN", secret: false, value: "abc", set: true, hosts: [] },
  { name: "GITHUB_TOKEN", secret: true, value: undefined, set: true, hosts: [] },
] as const;

/** What is pasted to import, and how many variables it holds. */
export const DOTENV = "A=1\nB=2";
export const TAKEN = 2;
