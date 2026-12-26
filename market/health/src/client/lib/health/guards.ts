export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);

export const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null => all.find((x) => x === v) ?? null;

export const nat = (v: unknown): number | null => {
  const n = int(v);
  return n !== null && n >= 0 ? n : null;
};
