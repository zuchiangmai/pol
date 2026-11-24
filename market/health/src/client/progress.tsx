/* 入库进度面板：收到结果自动入库，过程中从底部升起（协议 2.3：取回密文、解密、验签、写库）。
   只在这一趟取到了结果（total > 0）时显示，平时的空轮询不闪。 */

import { domain } from "@pol/locale/words";
import { CircleCheck, Loader } from "lucide-react";
import type { InboxState } from "./lib/health/inbox.ts";

const t = domain("health");

/** 4 步：取回密文、解密、验签、写库。返回现在在第几步（0 起），或 null 表示不显示 */
export function progressOf(s: InboxState): { step: number } | null {
  if (s.total <= 0) return null;
  switch (s.phase) {
    case "fetching":
      return { step: 0 };
    case "opening":
      return { step: 1 };
    case "verifying":
      return { step: 2 };
    case "saving":
      return { step: 3 };
    default:
      return null;
  }
}

export function Progress({ step, index, total }: { step: number; index: number; total: number }) {
  const labels = [t("从服务台取回密文"), t("在本机解密"), t("验证检测室签名"), t("写入本机加密库")];
  return (
    <section className="h-progress" role="status" aria-live="polite">
      <b>{t("正在收取新结果（{index, number} / {total, number}）", { index, total })}</b>
      <progress max={total} value={Math.max(0, index - 1) + (step + 1) / 4} />
      <ol>
        {labels.map((l, i) => (
          <li key={l} data-step={i < step ? "done" : i === step ? "now" : "wait"}>
            {i < step ? (
              <CircleCheck aria-hidden="true" />
            ) : i === step ? (
              <Loader aria-hidden="true" />
            ) : (
              <span className="h-circle" aria-hidden="true" />
            )}
            {l}
          </li>
        ))}
      </ol>
      <p className="h-note">{t("完成后数值将显示在首页")}</p>
    </section>
  );
}
