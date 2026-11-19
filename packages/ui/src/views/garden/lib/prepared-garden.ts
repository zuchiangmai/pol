import { type DraftV2, toDraftV2 } from "./draft-core.ts";
import { fromSource } from "./garden-import.js";

export interface PreparedEdition {
  owner: string;
  title: string;
  html: string;
  site?: Record<string, unknown>;
  revision?: string;
}
export interface PreparedGarden extends PreparedEdition {
  history?: PreparedEdition[];
  publication?: { revision: string; baseline: string[] };
  shown?: { kind: "" | "garden" | "static" | "podcast"; off: boolean; initial: boolean };
}

export function preparedGarden(value: unknown, owner: string): PreparedGarden | null {
  if (!/^[0-9a-f]{64}$/.test(owner) || !value || typeof value !== "object") return null;
  const p = value as PreparedGarden;
  if (p.owner !== owner || typeof p.title !== "string" || p.title.length > 500 || typeof p.html !== "string" || !p.html.trim()) return null;
  try {
    if (new TextEncoder().encode(JSON.stringify(p)).length > 900 * 1024) return null;
  } catch {
    return null;
  }
  if (
    p.history &&
    (!Array.isArray(p.history) ||
      p.history.length > 20 ||
      p.history.some((h) => !h || h.owner !== owner || typeof h.title !== "string" || typeof h.html !== "string" || !/^[0-9a-f]{64}$/.test(h.revision || "")))
  )
    return null;
  if (
    p.publication &&
    (!p.revision ||
      !/^[0-9a-f]{64}$/.test(p.revision) ||
      p.publication.revision !== p.revision ||
      !Array.isArray(p.publication.baseline) ||
      p.publication.baseline.length > 10000 ||
      p.publication.baseline.some((id) => typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)))
  )
    return null;
  if (
    p.shown &&
    (!["", "garden", "static", "podcast"].includes(p.shown.kind) ||
      typeof p.shown.off !== "boolean" ||
      typeof p.shown.initial !== "boolean" ||
      (p.shown.initial && (p.shown.kind !== "static" || p.shown.off)) ||
      (p.shown.off && p.shown.kind))
  )
    return null;
  return p;
}

export function preparedDraft(edition: PreparedEdition): DraftV2 | null {
  if (!edition.site) return null;
  try {
    return toDraftV2(fromSource(edition.site), {});
  } catch {
    return null;
  }
}

export function previewDocument(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content
    .querySelectorAll("script,meta,base,link,iframe,frame,object,embed,template,svg,math,set,animate,animateMotion,animateTransform,discard")
    .forEach((el) => {
      el.remove();
    });
  for (const el of template.content.querySelectorAll("*")) {
    for (const attr of [...el.attributes]) {
      if (/^on/i.test(attr.name) || ["href", "action", "formaction", "srcdoc", "ping", "target"].includes(attr.localName)) el.removeAttributeNode(attr);
    }
  }
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'"><meta name="referrer" content="no-referrer">${template.innerHTML}`;
}
