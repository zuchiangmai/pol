/* pol: what V0.2's curate told the desktop (os.waiting): the red count of the city's events waiting for review, for
   those who may review there (「n 场待审核」). It lives in the shell's overlay so that it keeps counting while another
   page is shown; it draws nothing. */
import type { CurateDesk } from "@pol/app-kit/views/curate";
import { useEffect } from "react";
import type { ViewOs } from "../../os.ts";
import { domain } from "../../v02/lib/i18n.js";

const t = domain("curate");

export function CurateTile({ os, api }: { os: ViewOs; api: CurateDesk }) {
  useEffect(() => {
    const recount = () => {
      const c = api.pick();
      const n = c ? api.cityEvents(c).filter((e) => e.review === "wait").length : 0;
      os.waiting?.(n, t("{n} 场待审核", { n }));
    };
    const stop = api.onChange(recount);
    api.load();
    recount();
    return stop;
  }, [os, api]);
  return null;
}
