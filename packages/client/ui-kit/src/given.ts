// The props of an object that have a value. React reads a prop left out and a
// prop set to undefined alike, and so do Radix, cmdk and react-day-picker; their
// types, under the repository's exactOptionalPropertyTypes, take only the first.
// Spread this where a widget hands on a prop it was given as optional.

export type Given<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

export function given<T extends Record<string, unknown>>(props: T): Given<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) if (value !== undefined) out[key] = value;
  return out as Given<T>;
}
