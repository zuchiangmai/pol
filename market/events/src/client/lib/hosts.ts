// Who hosts an event taken in from another platform (#456): its hosts there
// (srcHosts: their ids there, names, pictures, pages). One whose account the
// city's reviewers linked to a resident would be drawn as that resident; the
// city keeps no such links yet (V0.2's polis/account), so each is drawn with
// their name and picture there. One with no name is left out; an event taken
// in before its hosts were kept has the one name its source gave.

import type { Ev } from "../../model.ts";

/** One host as drawn: a resident (by their DID), or a name, picture and page on the other platform. */
export type HostFace = { readonly who: string } | { readonly name: string; readonly image: string; readonly url: string };

export function hostFaces(e: Pick<Ev, "src" | "srcHosts">): HostFace[] {
  if (!e.src) return [];
  const theirs = e.srcHosts.length ? e.srcHosts : [{ id: "", name: e.src.host || e.src.group, image: "", url: e.src.url }];
  return theirs.flatMap((x): HostFace[] => (x.name ? [{ name: x.name, image: x.image, url: x.url }] : []));
}
