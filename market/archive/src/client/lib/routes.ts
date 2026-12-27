import { personSlug, resolveCityDid, resolvePersonSlug } from "@pol/app-kit";
import type { Archive, Chan } from "../../model.ts";
import { eventMatsHref } from "../../routes.ts";
import type { ArchiveProps, Names } from "../store.ts";

export * from "../../routes.ts";

export function useEventMaterials(
  w: Archive,
  { useLink, usePanelInfo, go }: Pick<ArchiveProps, "useLink" | "usePanelInfo" | "go">,
  codes?: ReadonlyMap<string, string>,
) {
  const online = useLink((link) => link !== "down");
  const path = usePanelInfo((panel) => panel.path);
  const link = (c: Chan) => {
    const gallery =
      online &&
      w.read &&
      !w.closed &&
      !c.pending &&
      c.city === w.here?.id &&
      c.ev?.guestUpload &&
      typeof window !== "undefined" &&
      window.self === window.top &&
      /^https?:$/.test(window.location.protocol) &&
      window.location.pathname === path &&
      window.navigator.onLine !== false;
    return { href: eventMatsHref(w, c, codes), target: gallery ? "_top" : undefined };
  };
  const open = (c: Chan): void => {
    const { href, target } = link(c);
    if (target) window.location.assign(href);
    else go(href);
  };
  return { link, open };
}

function archivePeopleOf(w: Archive): string[] {
  const seen = new Set<string>();
  const add = (did: string): void => {
    if (did.startsWith("did:")) seen.add(did);
  };
  add(w.me);
  for (const r of w.residents) add(r);
  for (const c of w.chans.values()) add(c.by);
  for (const b of w.blocks.values()) {
    if (!b.may.see) continue;
    add(b.by);
    for (const p of b.creator ?? []) if (p.did) add(p.did);
    for (const a of b.articleCredits?.values() ?? []) {
      for (const p of a.creator ?? []) if (p.did) add(p.did);
    }
    if (b.sharer && "by" in b.sharer) add(b.sharer.by);
  }
  for (const list of w.comments.values()) {
    for (const r of list) add(r.by);
  }
  return [...seen];
}

export function personHrefOf(w: Archive, names: Names, did: string): string {
  const person = resolveCityDid(w, did);
  return `/archive/u/${personSlug(person, names.handle?.(person), archivePeopleOf(w))}`;
}

export function resolveArchivePerson(w: Archive, names: Names, param: string): string {
  const raw = decodeURIComponent(param).trim();
  if (!raw) return "";
  return resolveCityDid(
    w,
    resolvePersonSlug(raw, archivePeopleOf(w), {
      handleOf: (did) => names.handle?.(did),
      didOfHandle: (h) => names.didOfHandle?.(h),
    }) ?? raw,
  );
}
