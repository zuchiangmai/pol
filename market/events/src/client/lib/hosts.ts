import type { Ev } from "../../model.ts";

/** One host as drawn: a resident (by their DID), or a name, picture and page on the other platform. */
export type HostFace = { readonly who: string } | { readonly name: string; readonly image: string; readonly url: string };

export function hostFaces(e: Pick<Ev, "src" | "srcHosts">): HostFace[] {
  if (!e.src) return [];
  const fallback = e.src.host || e.src.group || e.src.from;
  const out: HostFace[] = [];
  const seenWho = new Set<string>();
  const theirs = e.srcHosts.length ? e.srcHosts : fallback ? [{ id: "", name: fallback, image: "", url: e.src.url }] : [];
  for (const x of theirs) {
    if (x.who) {
      if (!seenWho.has(x.who)) {
        seenWho.add(x.who);
        out.push({ who: x.who });
      }
      continue;
    }
    const name = x.name || fallback;
    if (name) out.push({ name, image: x.image, url: x.url });
  }
  return out;
}
