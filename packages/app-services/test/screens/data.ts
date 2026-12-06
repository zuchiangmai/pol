export const CITY = { did: "did:zu:zutest", name: "zutest" } as const;

export const HOST = { id: "city", label: "127.0.0.1:8993", kind: "city" } as const;
export const OWN = { id: "ai-own", label: "自己的 AI", kind: "app" } as const;
export const OLLAMA = { id: "ollama", label: "本机 · Ollama", kind: "local" } as const;

export const ROWS = [
  { name: "ai", sources: [HOST, OWN, OLLAMA], chosen: undefined, active: "city" },
  { name: "link", sources: [HOST], chosen: "city", active: "city" },
  { name: "stt", sources: [], chosen: undefined, active: undefined },
] as const;

export const ALL_WELL = [ROWS[0], ROWS[1]] as const;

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

export const CARDS = [
  { source: HOST, services: ["ai", "link"], keys: [] },
  { source: OWN, services: ["ai"], keys: [OWN_KEY] },
  { source: OLLAMA, services: ["ai"], keys: [SET_KEY, MODEL] },
] as const;

export const LOOSE = [
  { name: "OLD_TOKEN", secret: false, value: "abc", set: true, hosts: [] },
  { name: "GITHUB_TOKEN", secret: true, value: undefined, set: true, hosts: [] },
] as const;

export const DOTENV = "A=1\nB=2";
export const TAKEN = 2;
