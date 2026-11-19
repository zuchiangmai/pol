// 友人's view: V0.2's (view.jsx) as it was, handed the api V0.2's index.js
// handed it, made of the app's api and the page-side flows (flows.js).

import type { FriendsApi } from "@pol/app-kit/views/friends";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import type { ViewProps } from "../types.ts";
import { flows } from "./flows.js";
import { FriendsView } from "./view.jsx";

/**
 * Where a link of V0.2's friends view leads, as an `os.go` path: its own
 * pages (/friends/…), and V0.2's scanner (/passport/scan), which in pol is
 * this app's face-to-face page. Undefined for any other link.
 */
export function linkOf(pathname: string): string | undefined {
  if (pathname === "/passport/scan") return "friends/meet";
  return /^\/friends(?:\/|$)/.test(pathname) ? pathname.slice(1).replace(/\/$/, "") : undefined;
}

export function Friends({ os, api, sub, renderSlot }: ViewProps<FriendsApi>): ReactNode {
  const face = useMemo(() => flows(os, api), [os, api]);
  useEffect(() => face.listen(), [face]);
  const box = useRef<HTMLDivElement>(null);
  // V0.2's links name its own paths; the shell does not know /friends/… yet. Caught before the shell's own
  // link handler (which listens on the document), only for links inside this view.
  useEffect(() => {
    const onClick = (event: MouseEvent): void => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!(link instanceof HTMLAnchorElement) || !box.current?.contains(link)) return;
      const to = linkOf(new URL(link.href, document.baseURI).pathname);
      if (to === undefined) return;
      event.preventDefault();
      os.go(to);
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [os]);
  return (
    <div ref={box} style={{ display: "contents" }}>
      <FriendsView os={os} api={face.api} sub={sub} renderSlot={renderSlot} />
    </div>
  );
}
