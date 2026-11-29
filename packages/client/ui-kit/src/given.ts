type Given<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

export function given<T extends Record<string, unknown>>(props: T): Given<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) if (value !== undefined) out[key] = value;
  return out as Given<T>;
}
