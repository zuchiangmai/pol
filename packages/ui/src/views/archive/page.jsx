/* 档案馆's page: V0.2's view (view.jsx) given the one `api` it was written against — the app's (records) joined
   with the page's own work (flows.js) — and its styles. V0.2's frame followed the view's links itself; here a click
   on a link inside the archive (href "/archive/…", "/events/…") goes through os.go, as V0.2's addresses do. */
import { useEffect, useMemo } from "react";
import { pageApi } from "./flows.js";
import { ArchiveView } from "./view.jsx";
import "./archive.css";

export function ArchivePage({ os, api, sub }) {
  const full = useMemo(() => pageApi(os, api), [os, api]);
  useEffect(() => {
    const follow = (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest(".ar-frame a[href^='/']") : null;
      if (!a || a.target || a.hasAttribute("download")) return;
      e.preventDefault();
      os.go(a.getAttribute("href").slice(1));
    };
    document.addEventListener("click", follow);
    return () => document.removeEventListener("click", follow);
  }, [os]);
  return <ArchiveView os={os} sub={sub} api={full} />;
}
