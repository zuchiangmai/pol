interface ArchiveHandoffRef {
  readonly id: string;
  readonly by: string;
  readonly key: string;
  readonly title?: string;
}

export function parseArchiveHandoffParams(search: string): ArchiveHandoffRef | undefined {
  if (!search) return undefined;
  const params = new URLSearchParams(search);
  const raw = params.get("archive")?.trim() ?? "";
  if (!raw || raw.length > 260) return undefined;
  const tilde = raw.indexOf("~");
  if (tilde <= 0 || tilde === raw.length - 1) return undefined;
  const by = raw.slice(0, tilde).trim();
  const key = raw.slice(tilde + 1).trim();
  if (!by.startsWith("did:") || !key || /[\s/?#]/.test(by) || /[\s/?#]/.test(key)) return undefined;
  const title = params.get("title")?.trim().slice(0, 120);
  return {
    id: `${by}~${key}`,
    by,
    key,
    ...(title ? { title } : {}),
  };
}

export function buildArchiveHandoffPrompt(ref: ArchiveHandoffRef): string {
  const titleNote = ref.title ? ` (“${ref.title}”)` : "";
  return `Read my Archive transcript${titleNote} via get_record (by: "${ref.by}", type: "arc/item", key: "${ref.key}"), verify the facts, and immediately deliver an unpublished Post article draft to the canvas with deliver_draft (do not publish).`;
}
