import { CircleAlert, CircleCheck, X } from "lucide-react";
import type { ReactNode } from "react";
import type { PublishResult } from "../model.ts";
import type { PostTranslate } from "./rail.tsx";
import "./results.css";

/** After a send that did not reach every account: each account, whether it got the post, and why not. */
export function SendResults({
  results,
  t,
  onClose,
}: {
  readonly results: readonly PublishResult[];
  readonly t: PostTranslate;
  readonly onClose: () => void;
}): ReactNode {
  const ok = results.filter((r) => r.ok).length;
  return (
    <section className="ps-sent" role="status" aria-live="polite">
      <div className="ps-sent-h">
        <b>{ok > 0 ? t("Sent to {ok}. {n} didn’t go out.", { ok, n: results.length - ok }) : t("Nothing was sent.")}</b>
        <button type="button" className="ps-sent-x" aria-label={t("Close")} onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <ul className="ps-sent-list">
        {results.map((r) => (
          <li key={`${r.platform}:${r.label}`} data-ok={r.ok ? "" : undefined}>
            {r.ok ? <CircleCheck size={16} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />}
            <span className="ps-sent-who">{r.label}</span>
            {r.ok ? (
              r.url ? (
                <a href={r.url} target="_blank" rel="noreferrer">
                  {t("View")}
                </a>
              ) : (
                <span>{t("Sent")}</span>
              )
            ) : (
              <span className="ps-sent-why" dir="auto">
                {r.error === "offline"
                  ? t("You’re offline. The draft is kept, so you can send it later.")
                  : r.error === "account"
                    ? t("This account needs reconnecting. The draft is kept, so you can send it once it’s connected.")
                    : r.error === "timeout"
                      ? t("No result yet. The draft is kept; send it again later and it won’t post twice.")
                      : t("Not sent: {why}", { why: r.error ?? "" })}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
