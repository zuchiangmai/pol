/* 园地的两份（ADR 0013 补充）：编辑器那份和上传的页面那份都在根地块的同一条 site/tree 版本链上，链上最新的那一版是哪种就对外展示哪种。
   这里只是纯函数：从根地块签过的每一版算出现在展示哪一份、某一份最近发布的是哪一版，和顶栏那一粒状态标显示哪一样 */
import { current } from "./lib/site.js";

type Tree = { id: string; at: number; links?: string[]; body: { kind?: string; off?: boolean } };

/* 某一种（garden、static，不给就是哪种都算）最近发布的那一版：撤下的（off）不算。按时间，同一时间按指纹 */
export function lastOf<T extends Tree>(trees: T[], kind = ""): T | null {
  let got: T | null = null;
  for (const r of trees) if (!r.body.off && (!kind || r.body.kind === kind) && (!got || r.at > got.at || (r.at === got.at && r.id > got.id))) got = r;
  return got;
}

/* 现在对外展示的是哪一份：kind 是链头那一版的种法。撤下了的（仅自己可见）kind 是空的，hidden 是撤下前最后展示的那一版 */
export function shownOf<T extends Tree>(trees: T[]): { kind: string; off: boolean; hidden: T | null } {
  const head = current(trees) as T | null;
  if (!head) return { kind: "", off: false, hidden: null };
  if (head.body.off) return { kind: "", off: true, hidden: lastOf(trees) };
  return { kind: head.body.kind || "", off: false, hidden: null };
}

/* 顶栏只放一粒状态标：离线最要紧，其次草稿存不存得上（同步中、同步失败），再是发布的状态（有未发布的修改、未发布……），都没事就是已发布。
   sync 是草稿同步的状态（""、saving、saved、failed），publish 是发布的状态（"" 是发布了、发到了） */
export function chipOf({ online, sync, publish }: { online: boolean; sync: string; publish: string }): string {
  if (!online) return "offline";
  if (sync === "saving" || sync === "failed") return sync;
  return publish || "published";
}
