import type { MapFieldDescription } from "@pol/contract/outcome";
import { Cid, type FieldDescription } from "@pol/zu";

export interface Schema<T> {
  /** True when `value` has this shape; unknown fields of an object are let through. */
  readonly is: (value: unknown) => value is T;
  /** Protocol field description (`@pol/zu` svc.md) derived from this schema. */
  readonly field?: FieldDescription;
}

/** Object schema carrying both a runtime type guard and a `map` protocol `FieldDescription`. */
export interface ObjectSchema<T> extends Schema<T> {
  readonly field: MapFieldDescription;
  readonly shape?: Readonly<Record<string, Schema<unknown>>>;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

const of = <T>(is: (value: unknown) => boolean, field?: FieldDescription): Schema<T> => ({
  is: is as (value: unknown) => value is T,
  ...(field !== undefined ? { field } : {}),
});

type Shape = Readonly<Record<string, Schema<unknown>>>;
type OptionalKeys<P extends Shape> = { [K in keyof P]: undefined extends Infer<P[K]> ? K : never }[keyof P];
type ObjectOf<P extends Shape> = { readonly [K in Exclude<keyof P, OptionalKeys<P>>]: Infer<P[K]> } & {
  readonly [K in OptionalKeys<P>]?: Exclude<Infer<P[K]>, undefined>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Cid.isCid(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export const s = {
  string: (max = 20_000): Schema<string> => of((x) => typeof x === "string" && x.length <= max, { type: "string" }),
  text: (max = 20_000): Schema<string> => of((x) => typeof x === "string" && x.trim() !== "" && x.length <= max, { type: "string" }),
  number: (): Schema<number> => of((x) => typeof x === "number" && Number.isFinite(x), { type: "any" }),
  int: (): Schema<number> => of((x) => typeof x === "number" && Number.isSafeInteger(x), { type: "integer" }),
  boolean: (): Schema<boolean> => of((x) => typeof x === "boolean", { type: "boolean" }),
  bytes: (max = 10_000_000): Schema<Uint8Array> => of((x) => x instanceof Uint8Array && x.byteLength <= max, { type: "bytes" }),
  oneOf: <const L extends readonly string[]>(...values: L): Schema<L[number]> =>
    of((x) => typeof x === "string" && values.includes(x), { type: "string", enum: [...new Set(values)] }),
  array: <T>(item: Schema<T>, max = 1000): Schema<readonly T[]> =>
    of(
      (x) => Array.isArray(x) && x.length <= max && x.every((i) => item.is(i)),
      item.field ? { type: "list", items: item.field } : { type: "list" },
    ),
  optional: <T>(inner: Schema<T>): Schema<T | undefined> => of((x) => x === undefined || inner.is(x), inner.field),
  record: <T>(item: Schema<T>): Schema<Readonly<Record<string, T>>> =>
    of((x) => isPlainObject(x) && Object.values(x).every((v) => item.is(v)), { type: "map" }),
  object: <P extends Shape>(shape: P): ObjectSchema<ObjectOf<P>> => {
    const fields: { [name: string]: FieldDescription } = {};
    const req: string[] = [];
    for (const [key, prop] of Object.entries(shape)) {
      fields[key] = prop.field ?? { type: "any" };
      if (!prop.is(undefined)) req.push(key);
    }
    const field: MapFieldDescription = {
      type: "map",
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      ...(req.length > 0 ? { req } : {}),
    };
    return {
      is: ((x: unknown): boolean => {
        if (!isPlainObject(x)) return false;
        return Object.entries(shape).every(([key, prop]) => prop.is(x[key]));
      }) as (value: unknown) => value is ObjectOf<P>,
      field,
      shape,
    };
  },
  doc: <S extends Schema<unknown>>(schema: S, doc: string): S =>
    ({
      ...schema,
      field: { ...(schema.field ?? { type: "any" }), doc },
    }) as S,
};
