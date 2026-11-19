// What an app keeps on this device only, through ctx.data: sealed with the
// space's key, never sent anywhere. For what is the person's alone (a night's
// sleep, a health reading, a pet name for a friend).

import type { ValueMap } from "@pol/zu";
import type { AppServices } from "./context.ts";
import { malformed } from "./refusal.ts";
import type { Schema } from "./schema.ts";

export interface Local<T> {
  readonly type: string;
  /** Everything kept of this type that fits the schema. */
  list(data: AppServices["data"]): Promise<{ key: string; value: T }[]>;
  put(data: AppServices["data"], key: string, value: T): Promise<void>;
}

export function local<T>(type: string, schema: Schema<T>): Local<T> {
  return {
    type,
    async list(data) {
      const items = await data.read(type);
      return items.filter((item): item is { key: string; value: T & ValueMap } => schema.is(item.value));
    },
    async put(data, key, value) {
      if (!schema.is(value)) throw malformed(`not a ${type} item`);
      await data.write(type, key, value as unknown as ValueMap);
    },
  };
}
