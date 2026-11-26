// One schema per record type: it gives the body's TypeScript type and checks
// a body that arrived. It only checks: a signed body is never rebuilt from
// what a schema returns, so fields this version does not know stay as signed.

export interface Schema<T> {
  /** True when `value` has this shape; unknown fields of an object are let through. */
  readonly is: (value: unknown) => value is T;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

const of = <T>(is: (value: unknown) => boolean): Schema<T> => ({ is: is as (value: unknown) => value is T });

type Shape = Readonly<Record<string, Schema<unknown>>>;
type OptionalKeys<P extends Shape> = { [K in keyof P]: undefined extends Infer<P[K]> ? K : never }[keyof P];
type ObjectOf<P extends Shape> = { readonly [K in Exclude<keyof P, OptionalKeys<P>>]: Infer<P[K]> } & {
  readonly [K in OptionalKeys<P>]?: Exclude<Infer<P[K]>, undefined>;
};

export const s = {
  string: (max = 20_000): Schema<string> => of((x) => typeof x === "string" && x.length <= max),
  /** A string that is not empty once trimmed. */
  text: (max = 20_000): Schema<string> => of((x) => typeof x === "string" && x.trim() !== "" && x.length <= max),
  number: (): Schema<number> => of((x) => typeof x === "number" && Number.isFinite(x)),
  /** A whole number, such as a time in milliseconds. */
  int: (): Schema<number> => of((x) => typeof x === "number" && Number.isSafeInteger(x)),
  boolean: (): Schema<boolean> => of((x) => typeof x === "boolean"),
  oneOf: <const L extends readonly string[]>(...values: L): Schema<L[number]> => of((x) => typeof x === "string" && values.includes(x)),
  array: <T>(item: Schema<T>, max = 1000): Schema<readonly T[]> =>
    of((x) => Array.isArray(x) && x.length <= max && x.every((i) => item.is(i))),
  optional: <T>(inner: Schema<T>): Schema<T | undefined> => of((x) => x === undefined || inner.is(x)),
  record: <T>(item: Schema<T>): Schema<Readonly<Record<string, T>>> =>
    of((x) => x !== null && typeof x === "object" && !Array.isArray(x) && Object.values(x).every((v) => item.is(v))),
  object: <P extends Shape>(shape: P): Schema<ObjectOf<P>> =>
    of((x) => {
      if (x === null || typeof x !== "object" || Array.isArray(x)) return false;
      const map = x as Record<string, unknown>;
      return Object.entries(shape).every(([key, schema]) => schema.is(map[key]));
    }),
};
