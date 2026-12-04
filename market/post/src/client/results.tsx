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
        <b>{ok > 0 ? t("已发往 {ok} 处，{n} 处没有发出", { ok, n: results.length - ok }) : t("都没有发出")}</b>
        <button type="button" className="ps-sent-x" aria-label={t("关闭")} onClick={onClose}>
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
                  {t("查看")}
                </a>
              ) : (
                <span>{t("已发出")}</span>
              )
            ) : (
              <span className="ps-sent-why" dir="auto">
                {r.error === "offline"
                  ? t("没有连上网络，草稿留着，可稍后再发")
                  : r.error === "account"
                    ? t("这个账号要重新连接，草稿留着，连上后可再发")
                    : r.error === "timeout"
                      ? t("还没有收到结果，草稿留着；稍后再发，不会重复发出")
                      : t("没有发出：{why}", { why: r.error ?? "" })}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
