export type GrantShape = Readonly<Record<string, unknown>>;

const MEDIA = new Set(["files"]);

/** Whether `agreed` covers everything `asked` names: a version that asks for less or the same is covered. */
export function grantsCover(agreed: GrantShape, asked: GrantShape): boolean {
  return Object.keys(grantsBeyond(agreed, asked)).length === 0;
}

/** What `asked` names that `agreed` does not cover, in the same shape; empty when it is covered. */
export function grantsBeyond(agreed: GrantShape, asked: GrantShape): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [service, value] of Object.entries(asked)) {
    const left = beyond(agreed[service], value, MEDIA.has(service));
    if (left !== undefined) out[service] = left;
  }
  return out;
}

function beyond(agreed: unknown, asked: unknown, media: boolean): unknown {
  if (Array.isArray(asked)) {
    const have = Array.isArray(agreed) ? agreed.filter((x): x is string => typeof x === "string") : [];
    const left = asked.filter((entry) => typeof entry !== "string" || !have.some((a) => entryCovers(a, entry, media)));
    return left.length > 0 ? left : undefined;
  }
  if (asked !== null && typeof asked === "object") {
    const base = agreed !== null && typeof agreed === "object" && !Array.isArray(agreed) ? (agreed as Record<string, unknown>) : {};
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(asked)) {
      const left = beyond(base[key], value, media);
      if (left !== undefined) out[key] = left;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  if (asked === undefined || asked === null || asked === false) return undefined;
  return JSON.stringify(agreed) === JSON.stringify(asked) ? undefined : asked;
}

function entryCovers(agreed: string, asked: string, media: boolean): boolean {
  if (agreed === asked) return true;
  if (!media) return false;
  const have = agreed.trim().toLowerCase();
  const want = asked.trim().toLowerCase();
  if (have === "*/*" || have === want) return true;
  return have.endsWith("/*") && want.startsWith(have.slice(0, -1));
}

/** The services `asked` names that `agreed` does not. */
export function servicesBeyond(agreed: readonly string[], asked: readonly string[]): string[] {
  return asked.filter((name) => !agreed.includes(name));
}
