/* 管理 · 名单导出的 CSV（#371）。行和列都是 lib/ev.ts 的 csvRows 给的，这里只把状态、方式翻成字，时刻按这一场的时区写，再转义。
   状态的字是 parts.tsx 的 STATUS，方式的字名单标签上也用（KIND） */

import type { Ev } from "../../model.ts";
import type { T } from "../kit.ts";
import { csvRows, gmt, inputValue } from "../lib/ev.ts";
import { STATUS } from "../parts.tsx";

/* 签到方式；旧的签收算手动（和 lib/ev.ts 的 tally 一样） */
export const KIND = (t: T): Readonly<Record<string, string>> => ({
  scan: t("扫码"),
  self: t("自助", { $ctx: "签到方式：来宾扫现场二维码自助签到" }),
  manual: t("手动", { $ctx: "名单：主办在名单里手动签的到" }),
  seen: t("手动", { $ctx: "名单：主办在名单里手动签的到" }),
});

/* 一格：有逗号、引号、换行的加引号；= + - @ 和制表符开头的前面加 '，表格软件不当公式算 */
function cell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/* 身份号前 16 位：全是数字、或者像 12e45 那样能读成科学计数的，表格软件会当成数字、丢精度，前面加 ' 当文字 */
const idCell = (id: string): string => (/^\d+(e\d+)?$/i.test(id) ? `'${id}` : id);

/* 一个时刻按这一场的时区写：2027-01-15 19:30 GMT+8；没有就空着 */
const when = (e: Ev, ts: number | ""): string => (ts === "" ? "" : `${inputValue(ts, e.tz).replace("T", " ")} ${gmt(ts, e.tz)}`);

export function guestsCsv(t: T, e: Ev, name: (who: string) => string): string {
  const head = [t("名字"), t("身份号"), t("状态"), t("报名时间"), t("通过时间"), t("签到时间"), t("签到方式")];
  const status = STATUS(t);
  const kind = KIND(t);
  const rows = csvRows(e, name).map(([who, id, st, joinAt, okAt, checkAt, how]) => [
    cell(who),
    idCell(id),
    cell(status[st] || st),
    when(e, joinAt),
    when(e, okAt),
    when(e, checkAt),
    cell(kind[how] || ""),
  ]);
  /* 开头的 BOM 让表格软件按 UTF-8 读中文 */
  return `\uFEFF${[head.map(cell), ...rows].map((row) => `${row.join(",")}\r\n`).join("")}`;
}
