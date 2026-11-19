/* 大使馆's page in pol: V0.2's view (view.jsx) given V0.2's api, which is the app's api (market/embassy) with the
   page-side flows of V0.2's index.js around it (flows.js). V0.2's views link to themselves at /embassy/…: such a link
   is taken here, before the shell sees it, and goes where the installed app is (os.go). */
import { useEffect, useMemo } from "react";
import { EmbassyView } from "./view.jsx";
import { embassyFlows } from "./flows.js";
import "./embassy.css";

const OWN = /^\/embassy(?:\/|$)/;

export function EmbassyPage({ os, api, sub, renderSlot }) {
  const flows = useMemo(() => embassyFlows(os, api), [os, api]);
  useEffect(() => {
    /* On the window, in the capture phase: before the shell's own handler on the document */
    const on = (e) => {
      const a = e.target?.closest?.("a[href]");
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.target) return;
      const u = new URL(a.href, location.href);
      if (u.origin !== location.origin || !OWN.test(u.pathname)) return;
      e.preventDefault();
      e.stopPropagation();
      os.go(decodeURI(u.pathname).slice(1));
    };
    window.addEventListener("click", on, true);
    return () => window.removeEventListener("click", on, true);
  }, [os]);
  return <EmbassyView os={os} api={flows} sub={sub} renderSlot={renderSlot} />;
}
