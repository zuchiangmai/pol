/* 授权使用者：从护照码读出对方的身份号（开发指导 9 的 P17）。V0.2 照护照的做法验「此刻是我」（presentAt）并要求新鲜（fresh），
   不新鲜的、验不过的不提交：否则一张截图就能把别人加成服务人员。
   pol 还没有能当面证明「此刻是我」的护照码（V0.2 的 pass.js 和 os.didOf 都没有过来），验不了就不收：
   扫到什么都回 proof（界面写「码中的记录未通过验证」），不退回去收一张截图。不放界面文字：只返回代码。 */

/** kind：不是护照码；read：读不出来；proof：此刻是我验不过；stale：不新鲜（截图或过期）；self：是本人的码 */
export type PassResult = { ok: true; uid: string } | { ok: false; code: "kind" | "read" | "proof" | "stale" | "self" };

export async function staffFromPass(os: { me(): { id: string } }, text: string, _now: number = Date.now()): Promise<PassResult> {
  if (!text.trim()) return { ok: false, code: "read" };
  if (text.trim() === os.me().id) return { ok: false, code: "self" };
  return { ok: false, code: "proof" };
}
