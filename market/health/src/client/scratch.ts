import type { HealthModel } from "../model.ts";

interface SpaceScratch {
  get(key: string): Promise<any>;
  set(key: string, value: unknown): Promise<void>;
}

export function spaceScratch(kept: HealthModel["scratch"]): SpaceScratch {
  return {
    get: async (key) => {
      const json = await kept.get(key);
      return json === undefined ? undefined : (JSON.parse(json) ?? undefined);
    },
    set: (key, value) => kept.set(key, value === undefined ? undefined : JSON.stringify(value)),
  };
}
