import { grantedSlots } from "@pol/boot/grant";
import { facade } from "@pol/boot/sandbox";
import type { Context } from "cordis";

interface SlotOptions {
  readonly name: string;
  readonly key?: string;
  readonly id?: string;
}

interface Slots {
  inject(name: string, mount: () => () => void): () => void;
  register(options: SlotOptions, component: unknown): () => void;
}

function clientSlots(ctx: Context, name: string, id: string): Slots {
  const slots = ctx.get("slots") as Slots;
  const grants = new Set(grantedSlots(ctx));
  const check = (slot: string) => {
    if (slot !== "main" && !grants.has(slot)) throw new Error(`${name} is not granted slot ${slot}`);
  };
  return Object.freeze({
    inject(slot: string, mount: () => () => void) {
      check(slot);
      return slots.inject(slot, () => mount());
    },
    register(raw: SlotOptions, component: unknown) {
      const options = { ...raw };
      check(options.name);
      if (options.name === "main") {
        if (options.key !== name) throw new Error(`${name} can only register its own main page`);
        return slots.register({ ...options, key: id }, component);
      }
      if (typeof options.id !== "string" || !options.id.startsWith(`${name}/`)) {
        throw new Error(`Use ${name}/<entry> in ${options.name}`);
      }
      if (options.key !== undefined && typeof options.key !== "string") {
        throw new Error(`Use a string key in ${options.name}`);
      }
      const scopedKey = options.key === undefined ? undefined : `${id}/${options.key}`;
      return slots.register(
        {
          ...options,
          id: id + options.id.slice(name.length),
          ...(scopedKey === undefined ? {} : { key: scopedKey }),
        },
        component,
      );
    },
  });
}

export function clientPlugin(entry: unknown, name: string, id: string) {
  const key = `model.${name}`;
  const plugin = entry as { inject?: unknown; apply?: (ctx: object) => unknown };
  const apply = plugin.apply;
  const inject = plugin.inject;
  if (typeof apply !== "function" || !Array.isArray(inject) || inject.length !== 2 || !inject.includes("slots") || !inject.includes(key)) {
    throw new Error(`${name}'s client must inject slots and ${key}`);
  }
  return {
    name: `@app/${id}/${name}/client`,
    inject: ["slots", key],
    apply(ctx: Context) {
      const { effect, on, once } = facade(ctx);
      return apply(Object.freeze({ effect, on, once, slots: clientSlots(ctx, name, id), [key]: ctx.get(key) }));
    },
  };
}
