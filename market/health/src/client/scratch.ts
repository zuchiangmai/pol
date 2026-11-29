import type { HealthModel } from "../model.ts";

interface SpaceScratch {
  get(key: string): Promise<any>;
  set(key: string, value: unknown): Promise<void>;
}

export function spaceScratch(kept: HealthModel["scratch"]): SpaceScratch {
  const read = async (key: string): Promise<{ found: boolean; value: unknown }> => {
    const json = await kept.get(key);
    if (json === undefined) return { found: false, value: undefined };
    const value: unknown = JSON.parse(json);
    return { found: true, value: value === null ? undefined : value };
  };
  const write = (key: string, value: unknown): Promise<void> => kept.set(key, value === undefined ? undefined : JSON.stringify(value));
  return {
    get: async (key) => (await read(key)).value,
    set: write,
  };
}
