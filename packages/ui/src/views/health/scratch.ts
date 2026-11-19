// V0.2's os.scratch for health, kept in the health space (the app's api,
// `scratch`): each value as JSON text, under V0.2's own key names, so that
// code written against V0.2's scratch reads and writes as it did.
//
// `over(former)` reads V0.2's own scratch where the health space has nothing
// yet, and never writes to it: what is set lands in the health space. Taking a
// value away while V0.2 still holds one leaves a null in the health space, so
// V0.2's value does not show through again.

import type { HealthApi } from "@pol/app-kit/views/health";

export interface SpaceScratch {
  get(key: string): Promise<any>;
  set(key: string, value: unknown): Promise<void>;
  over(former: (key: string) => Promise<unknown>): { get(key: string): Promise<any>; set(key: string, value: unknown): Promise<void> };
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
    over(former) {
      return {
        async get(key) {
          const here = await read(key);
          return here.found ? here.value : former(key);
        },
        async set(key, value) {
          if (value === undefined && (await former(key)) !== undefined) await kept.set(key, "null");
          else await write(key, value);
        },
      };
    },
  };
}
