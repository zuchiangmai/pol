import type { Ev } from "../../model.ts";

/** One host as drawn: a resident (by their DID), or a name, picture and page on the other platform. */
export type HostFace = { readonly who: string } | { readonly name: string; readonly image: string; readonly url: string };

export function hostFaces(e: Pick<Ev, "src" | "srcHosts">): HostFace[] {
  if (!e.src) return [];
  const theirs = e.srcHosts.length ? e.srcHosts : [{ id: "", name: e.src.host || e.src.group, image: "", url: e.src.url }];
  return theirs.flatMap((x): HostFace[] => (x.name ? [{ name: x.name, image: x.image, url: x.url }] : []));
}
