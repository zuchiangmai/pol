import { materialEvent, type PostSnapshot, type UpsertExternalReceiptInput } from "./model.ts";

export function receiptContext(snap: PostSnapshot, input: UpsertExternalReceiptInput) {
  if (!snap.me || (input.viewerDid !== undefined && input.viewerDid !== snap.me)) return;
  if (input.cityDid !== undefined && (!snap.cityDid || input.cityDid !== snap.cityDid)) return;
  const draft = input.draftId ? snap.drafts.find((d) => d.id === input.draftId) : undefined;
  const material = !draft && input.draftId ? snap.archiveMaterials?.find((m) => m.ref === input.draftId) : undefined;
  const existing = input.noteKey ? snap.posted.find((n) => n.key === input.noteKey && n.by === snap.me) : undefined;
  const events = new Set([draft?.event, materialEvent(material), input.event, existing?.event].filter(Boolean));
  if (events.size > 1) return;
  return { draft, material, existing, event: draft?.event ?? materialEvent(material) ?? input.event ?? existing?.event };
}

export function serializeReceiptWrites() {
  let tail = Promise.resolve();
  return <T>(save: () => Promise<T>): Promise<T> => {
    const result = tail.then(save);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}
