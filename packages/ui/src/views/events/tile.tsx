/* pol: what V0.2's index.js told the desktop about 活动 (os.waiting, os.unread): the red count of sign-ups waiting for the
   person to let them in, in the events they host that are not over, and a dot when a review or a decision on their
   sign-up is unseen. It lives in the shell's overlay so that it keeps counting while another page is shown; it draws nothing. */
import type { EventsApi } from "@pol/app-kit/views/events";
import { useEffect } from "react";
import type { ViewOs } from "../../os.ts";
import { domain } from "../../v02/lib/i18n.js";
import { unseenDecisions, unseenReviews } from "./lib/ev.js";

const t = domain("events");

export function EventsTile({ os, api }: { os: ViewOs; api: EventsApi }) {
  useEffect(() => {
    const recount = () => {
      const n = api.waiting();
      os.waiting?.(n, t("{n} 人待审批", { n }));
      const w = api.world();
      os.unread?.(unseenReviews(w, api.me, api.reviewSeen()).length > 0 || unseenDecisions(w, api.me, api.joinSeen()).length > 0);
    };
    const stop = api.onChange(recount);
    api.load();
    recount();
    return stop;
  }, [os, api]);
  return null;
}
