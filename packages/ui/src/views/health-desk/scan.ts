/* 应用内相机扫码（经 lib/ui.js 的 scan；相机只经它开，这里不碰 getUserMedia）。
   相机每 300ms 认一次，同一张码会连着来好几回：处理着的时候，同一张码等同一个结果，只发一次请求。 */
import { scan } from "../../v02/lib/ui.js";
import type { DeskOs } from "./ctx.ts";

/** 同一张码失败以后，这么久之内不再重发：相机每 300 毫秒把同一张码递过来一次，不拦着的话对着一张没登记的码会一秒几次地打后端（审核 B8） */
export const RETRY_AFTER_MS = 3000;

/** handle 返回 true 收下并关纸，返回字符串显示为错误 */
export function scanOnce(os: DeskOs, title: string, hint: string, handle: (code: string) => Promise<true | string>, now: () => number = Date.now) {
  let taking: { code: string; p: Promise<true | string> } | null = null;
  let failed: { code: string; text: string; at: number } | null = null;
  return scan(os, title, hint, (code: string) => {
    if (failed && failed.code === code && now() - failed.at < RETRY_AFTER_MS) return failed.text;
    if (taking?.code !== code) {
      const p: Promise<true | string> = handle(code)
        .then((r) => {
          failed = r === true ? null : { code, text: r, at: now() };
          return r;
        })
        .finally(() => {
          if (taking?.p === p) taking = null;
        });
      taking = { code, p };
    }
    return taking.p;
  });
}
