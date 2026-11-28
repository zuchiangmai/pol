/* 挑人、列人时共用的几样（纯函数）：直接加人、团队、添加主办三张纸（index.js 的 pickPeople、pickTeam，hosts.tsx），名单（manage/guests.tsx）。
   shortlist：名字里有这几个字、或身份号开头对得上的（空着就是全部），已在名单上的在前，其余按名字排，一共最多 PICK_MAX 个；more 是没列出来的还有几个，
   界面写一句「继续输入名字查找更多」。贴一串名字批量加（lib/ev.js 的 matchNames）照旧在全部候选里找，不受这里截的影响。
   twins：列出来的人里重名的，名字后面带灰的身份号前 8 位（SHORT_ID）分得开。
   sourceOf：这个人怎么进的名单（取 lib/ev.js 的 people 的 log）：最近一次进名单是本人报名、再次报名，是自己报名；是主办加进名单的（ev/edit 的 guests），
   一分钟内又由同一位主办签了到的是现场加入（签到页的「加入并签到」先加进名单再签到，两条前后脚），别的是主办添加。log 里没有进名单这一步（旧的签收）的给空的 */

export const PICK_MAX = 30;
export const SHORT_ID = 8;
/* 加进名单和签到隔多久以内算「加入并签到」 */
const DOOR = 60e3;

export function shortlist(
  whos: readonly string[],
  {
    want = "",
    on = () => false,
    nameOf,
    handleOf,
  }: {
    want?: string;
    on?: (who: string) => boolean;
    nameOf: (who: string) => string;
    handleOf?: (who: string) => string | undefined;
  },
) {
  const raw = want.trim().toLowerCase();
  const q = raw.startsWith("@") ? raw.slice(1) : raw;
  const hits = whos.filter((who) => {
    if (!q) return true;
    const h = handleOf?.(who)?.toLowerCase() ?? "";
    return nameOf(who).toLowerCase().includes(q) || (h !== "" && h.includes(q)) || who.toLowerCase().includes(q);
  });
  const byName = (a: string, b: string) => nameOf(a).localeCompare(nameOf(b));
  const all = [...hits.filter(on).sort(byName), ...hits.filter((who) => !on(who)).sort(byName)];
  return { list: all.slice(0, PICK_MAX), more: Math.max(0, all.length - PICK_MAX) };
}

export function twins(whos: readonly string[], nameOf: (who: string) => string): Set<string> {
  const seen = new Map<string, number>();
  for (const who of whos) seen.set(nameOf(who), (seen.get(nameOf(who)) || 0) + 1);
  return new Set(whos.filter((who) => (seen.get(nameOf(who)) || 0) > 1));
}

type Step = { readonly k: string; readonly at: number; readonly by: string };
export function sourceOf(log: readonly Step[]): "self" | "host" | "door" | "" {
  let i = log.length - 1;
  while (i >= 0 && !["join", "rejoin", "add"].includes(log[i]?.k ?? "")) i--;
  const x = log[i];
  if (i < 0 || !x) return "";
  if (x.k !== "add") return "self";
  return log.slice(i + 1).some((y) => y.k === "check" && y.by === x.by && y.at - x.at < DOOR) ? "door" : "host";
}
