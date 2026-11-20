// V0.2's os.scratch for health, kept in the health space (the app's api,
// `scratch`): each value as JSON text, under V0.2's own key names, so that
// code written against V0.2's scratch reads and writes as it did.

import type { HealthApi } from "@pol/app-kit/views/health";

export interface SpaceScratch {
  get(key: string): Promise<any>;
  set(key: string, value: unknown): Promise<void>;
}

export function spaceScratch(kept: HealthApi["scratch"]): SpaceScratch {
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
