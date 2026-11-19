/* 档案馆「添加素材」的 AI 整理的请求（#491）：托盘交来要整理的几项（tidyTodo 挑出来的），40 项一批，
   每批签一条不进记录的 arc/ask（os.detach，what: "tidy"，签的是这一批请求的指纹；清单 detached 里写了 arc/ask），
   经设计助手的服务（services/ai 的 design）交给服务器的 tidy 模式（server/ai.py），回话过一遍 cleanTidy，几批并成一份给回去。
   这是后台顺手的整理，不是人点的动作：用不了、没成，一律回 null，不抛错、不弹提示、不写原因。
   能不能用，下面几样都要过（和 index.js 的 aiFor、aiOn 问的是同一句，再加两样只有整理才看的）：
   - 有设计助手的服务、os 签得了不进记录的（os.detach）；
   - 我住在这座城（os.city.get(城).members 有我）：服务器只替这座城的居民整理；
   - 服务器说这座城对我开着设计助手（ai.policy(我, 城).on，同 aiFor）；
   - 城配了 DeepSeek（os.city.keyNow("deepseek", 城).on 不是 false）：整理只花城的钱，城没配时服务器不拿自己的钥匙替它付，
     policy 却可能因为服务器的钥匙说开着；问不到（离线）不拦，交给服务器判；
   - 城的 DeepSeek 密钥能用（lib/keygate.js 的 keyGate 没有 stop：余额已用完、密钥无效的不交，用不了很久了先请服务器再测一次）。
   服务器一个人同时只整理一件：这个页面里的几次调用排着队，一批交完再交下一批。一批没成就不再交后面的，给回成了的那几批
   pol: there is no os.detach. The app asks the city's ai service, and the device signs who asks for the person, so a
   batch goes without an arc/ask when os.detach is not there. */

import { keyGate } from "../../v02/lib/keygate.js";
import { fingerprint } from "../../v02/lib/sign.js";
import { cleanTidy, joinTidy, type TidyItem, type TidyResult, tidyPayload } from "./lib/arc-tidy.ts";
import type { OsHandle } from "./lib/os.ts";

/** 设计助手的服务（services/ai）里用到的两样 */
export type TidyAi = {
  policy(id: string, polis: string): Promise<{ on?: boolean } | null | undefined>;
  design(body: unknown): Promise<unknown>;
};

export type TidyArgs = {
  os: Pick<OsHandle, "me" | "card" | "detach" | "city">;
  /** 设计助手的服务；还没到（os.need("ai") 没给）是 null */
  ai: TidyAi | null;
  /** 去处所在的城（index.js 的 cityFor）：用这座城的 DeepSeek */
  polis: string;
  /** 看的人的语言（lib/i18n.js 的 locale()），BCP 47 */
  lang: string;
  /** 要交的几项（arc-tidy.ts 的 tidyTodo 挑出来的；图片、文字不交） */
  items: readonly TidyItem[];
  /** 文件那一项的 id → 第一页的字 */
  texts?: Readonly<Record<string, string>> | ReadonlyMap<string, string>;
  /** 还交不交：每一批交给服务器之前最后问一次（问 policy、密钥的那几秒里人可能按了「不公开」、关了开关、关了纸），false 就不交 */
  ok?: () => boolean;
};

let turn: Promise<unknown> = Promise.resolve();

/** 交给城的 DeepSeek 整理：给回 { ids: 交过去的托盘 id, items: 每项的 tr、generic、title }（交给 applyTidy），用不了、没成是 null */
export function tidy(args: TidyArgs): Promise<TidyResult | null> {
  const run = turn.then(() => send(args));
  turn = run;
  return run;
}

async function send({ os, ai, polis, lang, items, texts, ok = () => true }: TidyArgs): Promise<TidyResult | null> {
  try {
    const me = os.me().id;
    const reqs = tidyPayload(items, { polis, lang, texts });
    if (!ai || !polis || !reqs.length || !os.city.get(polis)?.members?.has(me)) return null;
    if (!(await ai.policy(me, polis))?.on) return null;
    if ((await os.city.keyNow("deepseek", polis))?.on === false) return null;
    if ((await keyGate(os, polis, ["deepseek"])).stop) return null;
    const done: TidyResult[] = [];
    for (const req of reqs) {
      try {
        if (!ok()) break;
        if (!os.detach) {
          done.push(cleanTidy(await ai.design({ payload: req.payload }), req));
          continue;
        }
        const ask = await os.detach("arc/ask", { hash: await fingerprint(req.payload), what: "tidy" });
        if (!ok()) break;
        done.push(cleanTidy(await ai.design({ payload: req.payload, proof: [os.card()[0], ask] }), req));
      } catch {
        break;
      }
    }
    return done.length ? joinTidy(done) : null;
  } catch {
    return null;
  }
}
