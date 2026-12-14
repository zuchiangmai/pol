export interface RecordScopeInput {
  readonly by?: string;
  readonly type?: string;
  readonly body?: Record<string, unknown>;
}

export interface ClassifiedRecordScope {
  readonly readers: ReadonlySet<string> | "public";
  readonly label: string;
}

function extractDidStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.startsWith("did:")) out.push(trimmed);
    }
  }
  return out;
}

function extractSingleDid(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const trimmed = value.trim();
  return trimmed.startsWith("did:") ? [trimmed] : [];
}

export function classifyRecordScope(record: RecordScopeInput): ClassifiedRecordScope {
  const by = typeof record.by === "string" && record.by.trim() !== "" ? record.by.trim() : undefined;
  const type = typeof record.type === "string" && record.type.trim() !== "" ? record.type.trim() : undefined;
  const body = record.body;

  if (type === "me" || type?.startsWith("me/")) {
    return {
      readers: new Set(by ? [by] : []),
      label: `${type} (${by ?? "private"})`,
    };
  }

  if (body?.visibility === "private") {
    return {
      readers: new Set(by ? [by] : []),
      label: `${type ?? "record"} (${by ?? "private"})`,
    };
  }

  const explicitReaders = [
    ...extractDidStrings(body?.readers),
    ...extractDidStrings(body?.recipients),
    ...extractSingleDid(body?.recipient),
  ];
  const memberDids = extractDidStrings(body?.members);
  const isRestrictedVisibility = body?.visibility === "restricted" || body?.visibility === "circle";
  const isRestrictedType = type !== undefined && (type.startsWith("dm/") || type.startsWith("mail/") || type.startsWith("circle/"));

  if (isRestrictedVisibility || isRestrictedType) {
    const toDid = extractSingleDid(body?.to);
    const all = new Set<string>([...(by ? [by] : []), ...explicitReaders, ...memberDids, ...toDid]);
    return {
      readers: all,
      label: `${type ?? "record"} (${by ?? "restricted"})`,
    };
  }

  if (explicitReaders.length > 0) {
    const all = new Set<string>([...(by ? [by] : []), ...explicitReaders]);
    return {
      readers: all,
      label: `${type ?? "record"} (${by ?? "restricted"})`,
    };
  }

  return {
    readers: "public",
    label: `${type ?? "record"} (${by ?? "public"})`,
  };
}
