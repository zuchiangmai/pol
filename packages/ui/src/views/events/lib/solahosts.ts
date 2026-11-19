/* 收进来的一场的主办是谁（#456）。从外面收进来的活动（ev/event 的 src，见 lib/ev.js）带着那边的主办名单（srcHosts：那边的账号编号、名字、头像、个人页），
   那边的账号在城里是谁，由能审的人（协调者、策展人）签一条城的记录说明：
   - 对上：polis/account，links 是 [城, 本城居民]，body { from, id }——from 是来源的名字（"Social Layer"），id 是那边的账号编号；
   - 解除：polis/account，links 是 [城]，body { from, id, on: false }。
   只认签的那一刻能审这座城的人签的；同一个账号最新的一条算数；记录只增不减。不按名字匹配，不替那边的名字生成城里的身份，不对到待领签证。
   这是城的记录（polis/*）：lib/polis.js 收在城里（c.accounts），应用经 os.city 拿到的城就带着，不用另外声明读取。
   服务器（server/city.py 的 _judge）只收能审的人签的、对到居民的。 */
/* pol: the city keeps no account links yet (V0.2 polis/account), so none is counted: no event is taken in from elsewhere. */
const reviewAt = (_c: unknown, _by: string, _at: number): boolean => false;

export const ACCOUNT = "polis/account";
const SID = /^[\w.:-]{1,80}$/;
const HEX = /^[0-9a-f]{64}$/;

/* 那边的一位主办（lib/ev.js 的 cleanSrcHosts 洗过的）：id 是那边的账号编号，只写了名字、没有账号的是空的；
   own 只有建这一场的那个账号带着（那边验过登录的人），联合主办没有 */
export type SrcHost = { id: string; name: string; image: string; url: string; own?: boolean };
/* 一条对应：那边的哪个账号（from、id）对到城里的谁（who）；rec 是那一条记录，by 是签的人 */
export type AccountLink = { from: string; id: string; who: string; rec: string; by: string; at: number };
/* 主办一栏画的一位：城里的人（who 是身份号，名字和头像照城里的），或者那边的名字（头像 image、点了去的地址 url，没有是空的） */
export type HostFace = { who: string } | { name: string; image: string; url: string };

type AccountRec = { id: string; by: string; at: number; links: string[]; body?: { from?: unknown; id?: unknown; on?: unknown } | null };
export type AccountCity = { id: string; members: ReadonlySet<string>; accounts?: AccountRec[] };
export type SrcEvent = { src: { from: string; host: string; group: string; url: string } | null; srcHosts?: SrcHost[] };

export const accountKey = (from: string, id: string) => `${from} ${id}`;

/* 一座城里每个账号现在对到谁：键是 accountKey(来源, 那边的账号编号)。解除了的不在表里。
   对到的人后来还是不是居民，这里不管（画的时候看，见 hostFaces） */
export function accountsOf(c: AccountCity): Map<string, AccountLink> {
  const last = new Map<string, AccountLink>();
  for (const r of c.accounts || []) {
    const b = r.body || {},
      off = b.on === false,
      who = off ? "" : r.links?.[1];
    if (r.links?.[0] !== c.id || typeof b.from !== "string" || !b.from || b.from.length > 40 || typeof b.id !== "string" || !SID.test(b.id)) continue;
    if (off ? r.links.length !== 1 : r.links.length !== 2 || typeof who !== "string" || !HEX.test(who)) continue;
    if (!reviewAt(c, r.by, r.at)) continue;
    const k = accountKey(b.from, b.id),
      was = last.get(k);
    if (was && (was.at > r.at || (was.at === r.at && was.rec > r.id))) continue;
    last.set(k, { from: b.from, id: b.id, who: who || "", rec: r.id, by: r.by, at: r.at });
  }
  for (const [k, x] of last) if (!x.who) last.delete(k);
  return last;
}

/* 收进来的一场，主办一栏画哪几位（活动的卡片、抽屉、公开页都用这一份）。
   那边的名单 theirs：有 srcHosts 用它；以前收进来、还没补上名单的，只有 src 里那一个名字，点了去那边的这一场。
   负责人 2026-11-13：「对应后就以他的城邦身份优先」——建这一场的那个账号对上了本城居民的，画城里的身份；没对上的、联合主办画那边的名字和头像。 */
export function hostFaces(e: SrcEvent, c: AccountCity | null): HostFace[] {
  if (!e.src) return [];
  const theirs: SrcHost[] = e.srcHosts?.length ? e.srcHosts : [{ id: "", name: e.src.host || e.src.group, image: "", url: e.src.url }];
  /* 只有建这一场的那个账号（own，lib/ev.js 的 cleanSrcHosts）能换成城里的身份：那是那边验过登录的人。
     联合主办是建的人随手写上的，外人建一场、把别人的账号挂成联合主办就能借他的城里身份，所以照旧画那边的名字（#456 风险审查）。
     不看「名单头一位」：建的人那边昵称是一个空格，他那一位就被去掉，联合主办顶上来（#456 复审）。
     对到的人现在不是本城居民了、手上没有这座城的记录（c 是 null），都退回那边的名字 */
  const links = c ? accountsOf(c) : null,
    from = e.src.from;
  return theirs.flatMap((x): HostFace[] => {
    const who = (x.own === true && x.id && links?.get(accountKey(from, x.id))?.who) || "";
    if (who && c?.members.has(who)) return [{ who }];
    return x.name ? [{ name: x.name, image: x.image, url: x.url }] : [];
  });
}
