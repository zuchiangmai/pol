// Social Layer's sheets, each the parts library's Sheet, open while its part
// says so: connecting the city (an email, then the code Social Layer mails,
// then the group it sends to), disconnecting it, following a group, matching
// an account to a resident, and turning a group's automatic intake on (or
// changing it) and off. The words and buttons are V0.2's. The login is kept
// by the city's host (the city's sola service), never on this device.

import { Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { FROM, type SolaAccount, type SolaFollow, type SolaGroupRef } from "../model.ts";
import { here, said } from "./common.tsx";
import type { Names, SolaFace, SolaProps, T } from "./face.ts";
import { localTz, wall } from "./lib/ev.ts";
import { dayOf, type Group, type MemberGroup } from "./lib/sola.ts";

type City = { readonly id: string; readonly name: string };
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A sheet that is open while it is drawn: closing it tells its part. */
const shut = (onClose: () => void) => (open: boolean) => {
  if (!open) onClose();
};

/* ---------- 连上：协调者交邮箱 → 验证码 → 挑一个组（签 sola/bind）；凭证只到主机 ---------- */
export function ConnectSheet({
  c,
  requestCode,
  onSent,
  onClose,
  t,
}: {
  readonly c: City;
  readonly requestCode: SolaFace["requestCode"];
  readonly onSent: (email: string) => void;
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const yes = async (): Promise<void> => {
    const typed = email.trim();
    if (!EMAIL.test(typed)) return setErr(t("邮箱格式不正确"));
    setBusy(true);
    try {
      await requestCode(c, typed);
      onSent(typed);
    } catch (x) {
      setBusy(false);
      setErr(said(x));
    }
  };
  return (
    <Sheet
      open
      onOpenChange={shut(onClose)}
      title={t("连接 Social Layer")}
      closeLabel={t("取消")}
      closable={!busy}
      error={err}
      className="sl-sheet"
    >
      <label className="sl-lab">
        {t("邮箱")}
        <input
          className="sl-sheet-in"
          type="email"
          autoComplete="email"
          placeholder={t("本城专用邮箱")}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <div className="sl-sheet-acts">
        <button type="button" className="sl-sheet-btn primary" disabled={busy} onClick={yes}>
          {t("发送验证码")}
        </button>
        <button type="button" className="sl-sheet-btn" onClick={onClose}>
          {t("取消")}
        </button>
      </div>
      <p className="sl-sheet-meta">{t("Social Layer 将向此邮箱发送验证码", { $key: true })}</p>
    </Sheet>
  );
}

export function CodeSheet({
  c,
  email,
  host,
  requestCode,
  login,
  toast,
  onIn,
  onClose,
  t,
}: {
  readonly c: City;
  readonly email: string;
  readonly host: string;
  readonly requestCode: SolaFace["requestCode"];
  readonly login: SolaFace["login"];
  readonly toast: SolaProps["toast"];
  readonly onIn: (account: SolaAccount | null) => void;
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const yes = async (): Promise<void> => {
    const typed = code.trim();
    if (!/^\w{4,12}$/.test(typed)) return setErr(t("验证码格式不正确"));
    setBusy(true);
    try {
      const j = await login(c, email, typed);
      onIn(j.account || null);
    } catch (x) {
      setBusy(false);
      setErr(said(x));
    }
  };
  const again = async (): Promise<void> => {
    try {
      await requestCode(c, email);
      toast(t("验证码已重新发送"));
    } catch (x) {
      setErr(said(x));
    }
  };
  return (
    <Sheet open onOpenChange={shut(onClose)} title={t("验证码")} closeLabel={t("关闭")} closable={!busy} error={err} className="sl-sheet">
      <p className="sl-sheet-meta">{t("已发送至 {email}", { email })}</p>
      <input
        className="sl-sheet-in sl-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={12}
        aria-label={t("验证码")}
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <div className="sl-sheet-acts">
        <button type="button" className="sl-sheet-btn primary" disabled={busy} onClick={yes}>
          {t("连接", { $ctx: "按钮：用验证码连接 Social Layer" })}
        </button>
        <button type="button" className="sl-sheet-btn" onClick={again}>
          {t("重新发送")}
        </button>
      </div>
      <p className="sl-sheet-meta">{t("登录凭证保存在 {host}，仅用于发送 {city} 的活动", { host, city: c.name, $key: true })}</p>
    </Sheet>
  );
}

/** A list of groups to pick from, each with its picture, names, how many events, and a tag. */
function Groups({
  gs,
  tag,
  pick,
  t,
}: {
  readonly gs: readonly Group[];
  readonly tag: (g: Group) => string;
  readonly pick: (g: Group) => void;
  readonly t: T;
}): ReactNode {
  return gs.map((g) => (
    <li key={g.id}>
      <button type="button" className="sl-group" onClick={() => pick(g)}>
        <span className="sl-gimg" style={g.image ? { backgroundImage: `url('${g.image}')` } : undefined} />
        <span className="sl-grow">
          <b>{g.nickname}</b>
          <span>
            @{g.name}
            {g.count !== null ? ` · ${t("{n} 场", { n: g.count })}` : ""}
          </span>
        </span>
        {tag(g) ? <i className="sl-pub">{tag(g)}</i> : null}
      </button>
    </li>
  ));
}

/** What a search for groups found: nothing asked yet, the groups, or that Social Layer could not be reached. */
type Found = readonly Group[] | "bad" | null;

/** Searches groups as the person types, once they stop for a moment; `now` asks at once. */
function useSearch(searchGroups: SolaFace["searchGroups"], q: string, now: boolean): Found {
  const [found, setFound] = useState<Found>(null);
  useEffect(() => {
    const words = q.trim();
    if (!words) {
      setFound(null);
      return;
    }
    let live = true;
    const timer = setTimeout(
      () =>
        searchGroups(words).then(
          (gs) => {
            if (live) setFound(gs);
          },
          () => {
            if (live) setFound("bad");
          },
        ),
      now ? 0 : 300,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, now, searchGroups]);
  return found;
}

function FoundList({
  found,
  pick,
  tag,
  t,
}: {
  readonly found: Found;
  readonly pick: (g: Group) => void;
  readonly tag: (g: Group) => string;
  readonly t: T;
}): ReactNode {
  return (
    <ul className="sl-groups">
      {found === "bad" ? (
        <li className="sl-sheet-meta">{t("无法连接 Social Layer")}</li>
      ) : found === null ? null : found.length ? (
        <Groups gs={found.slice(0, 12)} tag={tag} pick={pick} t={t} />
      ) : (
        <li className="sl-sheet-meta">{t("未找到")}</li>
      )}
    </ul>
  );
}

/* 挑组：上面是登录的账号在那边所在的组（全列，owner、manager 在前，标身份；别的身份都算成员），下面是搜索框。
   账号一个组都不在、取不到时，拿城名去搜 */
export function GroupSheet({
  c,
  account,
  via,
  accountGroups,
  searchGroups,
  bindGroup,
  onClose,
  t,
}: {
  readonly c: City;
  readonly account: SolaAccount | null;
  readonly via: string;
  readonly accountGroups: SolaFace["accountGroups"];
  readonly searchGroups: SolaFace["searchGroups"];
  readonly bindGroup: SolaFace["bindGroup"];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [mine, setMine] = useState<readonly MemberGroup[] | undefined>(account ? undefined : []);
  const [q, setQ] = useState("");
  const [now, setNow] = useState(false);
  const [err, setErr] = useState("");
  const found = useSearch(searchGroups, q, now);
  const typed = useRef(false);
  const PUBLISH: Readonly<Record<string, string>> = {
    everyone: t("所有人可发布", { $ctx: "Social Layer 的组：所有人可发布活动" }),
    member: t("成员可发布", { $ctx: "Social Layer 的组：成员可发布活动" }),
    manager: t("仅管理员可发布", { $ctx: "Social Layer 的组：仅管理员可发布活动" }),
  };
  const ROLE: Readonly<Record<string, string>> = {
    owner: t("所有者", { $ctx: "Social Layer 组里的身份：所有者" }),
    manager: t("管理员", { $ctx: "Social Layer 组里的身份：管理员" }),
    member: t("成员", { $ctx: "Social Layer 组里的身份：成员" }),
  };
  /* 没有账号所在的组：搜索框填上城名去搜（人已经在搜别的就不动） */
  useEffect(() => {
    let live = true;
    const byName = (): void => {
      if (!live) return;
      setMine([]);
      if (!typed.current) {
        setNow(true);
        setQ(c.name);
      }
    };
    if (!account) byName();
    else
      accountGroups(account).then((gs) => {
        if (!gs.length) return byName();
        if (live) setMine(gs);
      }, byName);
    return () => {
      live = false;
    };
  }, [account, accountGroups, c.name]);
  const choose = async (g: Group): Promise<void> => {
    try {
      await bindGroup(c, { id: g.id, name: g.name, nickname: g.nickname } satisfies SolaGroupRef, account, via);
      onClose();
    } catch (x) {
      setErr(said(x));
    }
  };
  return (
    <Sheet open onOpenChange={shut(onClose)} title={t("发送至的组")} closeLabel={t("关闭")} error={err} className="sl-sheet">
      <ul className="sl-groups sl-mine">
        {mine === undefined ? (
          <li className="sl-sheet-meta">{t("正在搜索…")}</li>
        ) : (
          <Groups gs={mine} tag={(g) => ROLE[(g as MemberGroup).role] || ROLE.member || ""} pick={choose} t={t} />
        )}
      </ul>
      <input
        className="sl-sheet-in"
        type="search"
        autoComplete="off"
        placeholder={t("搜索组")}
        aria-label={t("搜索组")}
        value={q}
        onChange={(e) => {
          typed.current = true;
          setNow(false);
          setQ(e.target.value);
        }}
      />
      <FoundList found={found} tag={(g) => PUBLISH[g.publish] ?? ""} pick={choose} t={t} />
      <p className="sl-sheet-meta">{t("本城已通过和以后通过的公开活动都将发送至该组，署名为各场主办", { $key: true })}</p>
    </Sheet>
  );
}

/* 断开：签一条空的 sola/bind，再请主机删掉凭证。先问一句，写明后果 */
export function UnbindSheet({
  c,
  unbindGroup,
  logout,
  onClose,
  t,
}: {
  readonly c: City;
  readonly unbindGroup: SolaFace["unbindGroup"];
  readonly logout: SolaFace["logout"];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const yes = async (): Promise<void> => {
    setBusy(true);
    try {
      await unbindGroup(c);
      try {
        await logout(c);
      } catch {
        /* 主机上的凭证删不掉也不要紧：没有组就不发 */
      }
      onClose();
    } catch (x) {
      setBusy(false);
      setErr(said(x));
    }
  };
  return (
    <Sheet
      open
      onOpenChange={shut(onClose)}
      title={t("断开 Social Layer？")}
      closeLabel={t("取消")}
      closable={!busy}
      error={err}
      className="sl-sheet"
    >
      <p className="sl-sheet-meta">{t("已发送的活动仍保留在 Social Layer 上；此后通过的活动不再发送", { $key: true })}</p>
      <div className="sl-sheet-acts">
        <button type="button" className="sl-sheet-btn danger" disabled={busy} onClick={yes}>
          {t("断开")}
        </button>
        <button type="button" className="sl-sheet-btn" onClick={onClose}>
          {t("取消")}
        </button>
      </div>
    </Sheet>
  );
}

/* ---------- 收进来：订一个组 ---------- */
export function FollowSheet({
  c,
  searchGroups,
  follow,
  toast,
  onClose,
  t,
}: {
  readonly c: City;
  readonly searchGroups: SolaFace["searchGroups"];
  readonly follow: SolaFace["follow"];
  readonly toast: SolaProps["toast"];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [q, setQ] = useState("");
  const found = useSearch(searchGroups, q, false);
  const choose = async (g: Group): Promise<void> => {
    onClose();
    try {
      await follow(c, { id: g.id, name: g.name, nickname: g.nickname }, true);
    } catch (x) {
      toast(said(x), true);
    }
  };
  return (
    <Sheet open onOpenChange={shut(onClose)} title={t("订阅组")} closeLabel={t("关闭")} className="sl-sheet">
      <input
        className="sl-sheet-in"
        type="search"
        autoComplete="off"
        placeholder={t("搜索组")}
        aria-label={t("搜索组")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <FoundList found={found} tag={() => ""} pick={choose} t={t} />
      <p className="sl-sheet-meta">{t("订阅后，其全部活动列在月历中；收入的活动才进入本城日历", { $key: true })}</p>
    </Sheet>
  );
}

/* 挑一位本城居民：按名字排，能搜；重名的名字后面带灰的身份号前几位 */
export function ResidentSheet({
  c,
  a,
  residents,
  names,
  linkAccount,
  onClose,
  t,
}: {
  readonly c: City;
  readonly a: {
    readonly id: string;
    readonly name: string;
    readonly image: string;
    readonly url: string;
    readonly n: number;
    readonly who: string;
  };
  readonly residents: readonly string[];
  readonly names: Names;
  readonly linkAccount: SolaFace["linkAccount"];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const all = residents.map((id) => ({ id, name: names.of(id) })).sort((x, y) => x.name.localeCompare(y.name));
  const dup = new Set(all.filter((x, i) => all.some((y, j) => i !== j && y.name === x.name)).map((x) => x.id));
  const words = q.trim().toLowerCase();
  const hits = all.filter((x) => !words || x.name.toLowerCase().includes(words) || x.id.startsWith(words)).slice(0, 30);
  const choose = async (who: string): Promise<void> => {
    try {
      await linkAccount(c, a, who);
      onClose();
    } catch (x) {
      setErr(said(x));
    }
  };
  return (
    <Sheet open onOpenChange={shut(onClose)} title={t("对应到本城居民")} closeLabel={t("关闭")} error={err} className="sl-sheet">
      <p className="sl-sheet-meta" dir="auto">
        {a.name}
      </p>
      <input
        className="sl-sheet-in"
        type="search"
        autoComplete="off"
        placeholder={t("搜索居民")}
        aria-label={t("搜索居民")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="sl-groups">
        {hits.length ? (
          hits.map((x) => (
            <li key={x.id}>
              <button type="button" className="sl-group" onClick={() => choose(x.id)}>
                <span className="sl-sig">
                  <Sigil value={x.id} size={28} />
                </span>
                <span className="sl-grow">
                  <b dir="auto">{x.name}</b>
                  {dup.has(x.id) ? <span>{x.id.slice(0, 8)}</span> : null}
                </span>
              </button>
            </li>
          ))
        ) : (
          <li className="sl-sheet-meta">{t("未找到")}</li>
        )}
      </ul>
    </Sheet>
  );
}

/** The wanted part of V0.2's solaauto.wanted: one not cancelled, on or after the first day, and of a series only when weekly ones are taken. */
const wanted = (
  x: { readonly cancelled: boolean; readonly series: string },
  auto: { readonly since: string; readonly weekly: boolean },
  day: string,
): boolean => !x.cancelled && day >= auto.since && (auto.weekly || !x.series);
const shift = (k: string, n: number): string => new Date(Date.parse(`${k}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/* 开启（也是改设置、卸任以后重新开启）：起始日期默认今天，范围全部或几个标签，每周重复的收不收；底下写现在符合几场 */
export function AutoSheet({
  c,
  f,
  useLayer,
  useNow,
  upcoming,
  between,
  tagsOf,
  autoOn,
  onClose,
  t,
}: SolaProps & { readonly c: City; readonly f: SolaFollow; readonly onClose: () => void }): ReactNode {
  const grant = useLayer((l) => (here(l, c.id) ? l.autos.get(f.group.id) : undefined));
  const was = grant?.auto ? grant : null;
  const events = useLayer((l) => l.events);
  const skips = useLayer((l) => (here(l, c.id) ? l.skips : new Set<string>()));
  const today = useNow((n) => wall(n, localTz()).key);
  const [since, setSince] = useState(() => was?.auto?.since || today);
  const [scope, setScope] = useState<"all" | "tags">(was?.tags.length ? "tags" : "all");
  const [tags, setTags] = useState<readonly string[]>(was ? was.tags : []);
  const [weekly, setWeekly] = useState(was?.auto ? was.auto.weekly : true);
  const [offered, setOffered] = useState<readonly string[] | undefined>(undefined);
  const [list, setList] = useState<
    | readonly { readonly id: string; readonly cancelled: boolean; readonly series: string; readonly start: number; readonly tz: string }[]
    | null
    | undefined
  >(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const initTags = useRef(tags);
  useEffect(() => {
    let live = true;
    tagsOf(f.group.id).then((xs) => {
      if (live) setOffered([...new Set([...initTags.current, ...xs])]);
    });
    return () => {
      live = false;
    };
  }, [f.group.id, tagsOf]);
  /* 现在符合几场：读那边接下来的（只要选了的标签）；起始日期在今天以前的，再加起始日期到今天那一段（和主机收的一样，前后各多一天）。
     按起始日期、每周重复数一数，同一场只算一次。读不到就不写 */
  useEffect(() => {
    let live = true;
    const only = scope === "tags" ? tags : [];
    setList(undefined);
    Promise.all([
      upcoming(f.group.id, only),
      DAY.test(since) && since < today ? between(f.group.id, shift(since, -1), shift(today, 1), only) : [],
    ]).then(
      (lists) => {
        if (live) setList([...new Map(lists.flat().map((x) => [x.id, x])).values()]);
      },
      () => {
        if (live) setList(null);
      },
    );
    return () => {
      live = false;
    };
  }, [since, scope, tags, f.group.id, today, upcoming, between]);
  const count = (): string => {
    if (list === undefined) return t("正在读取");
    if (list === null || !DAY.test(since)) return "";
    const taken = new Set([...events.values()].filter((e) => e.polis === c.id && e.src?.from === FROM).map((e) => e.src?.id));
    const k = list.filter((x) => !taken.has(x.id) && !skips.has(x.id) && wanted(x, { since, weekly }, dayOf(x))).length;
    return t("符合 {n} 场 · 之后新增的一并收入", { n: k });
  };
  const yes = async (): Promise<void> => {
    const only = scope === "tags" ? tags : [];
    if (!DAY.test(since)) return setErr(t("请先填写起始日期"));
    if (scope === "tags" && !only.length) return setErr(t("请先选择标签"));
    setBusy(true);
    try {
      await autoOn(c, f, { since, tags: only, weekly });
      onClose();
    } catch (x) {
      setBusy(false);
      setErr(said(x));
    }
  };
  const flip = (x: string): void => setTags((had) => (had.includes(x) ? had.filter((y) => y !== x) : [...had, x].slice(0, 8)));
  return (
    <Sheet
      open
      onOpenChange={shut(onClose)}
      title={t("自动收入 · {group}", { group: f.group.nickname })}
      closeLabel={t("取消")}
      closable={!busy}
      error={err}
      className="sl-sheet"
    >
      <label className="sl-lab">
        {t("起始日期")}
        <input className="sl-sheet-in" type="date" value={since} onChange={(e) => setSince(e.target.value)} />
      </label>
      <div className="sl-af">
        <span className="sl-lab">{t("范围")}</span>
        <div className="sl-seg" role="radiogroup" aria-label={t("范围")}>
          {/* biome-ignore lint/a11y/useSemanticElements: a segmented control, as 策展's; a fieldset would bring its own frame */}
          <button
            type="button"
            role="radio"
            aria-checked={scope === "all"}
            className={scope === "all" ? "on" : ""}
            onClick={() => setScope("all")}
          >
            {t("全部", { $ctx: "范围：组里的全部活动" })}
          </button>
          {/* biome-ignore lint/a11y/useSemanticElements: a segmented control, as 策展's; a fieldset would bring its own frame */}
          <button
            type="button"
            role="radio"
            aria-checked={scope === "tags"}
            className={scope === "tags" ? "on" : ""}
            hidden={offered !== undefined && offered.length === 0}
            onClick={() => setScope("tags")}
          >
            {t("按标签")}
          </button>
        </div>
        <div className="sl-chips" hidden={scope !== "tags"}>
          {(offered ?? []).map((x) => (
            <button key={x} type="button" className="sl-chip" aria-pressed={tags.includes(x)} onClick={() => flip(x)}>
              {x}
            </button>
          ))}
        </div>
      </div>
      <div className="sl-arow">
        <span className="sl-grow">{t("每周重复的活动")}</span>
        <Switch className="sl-switch" aria-label={t("每周重复的活动")} checked={weekly} onCheckedChange={setWeekly} />
      </div>
      <p className="sl-an" aria-live="polite">
        {count()}
      </p>
      <p className="sl-sheet-meta">
        {t("收入的活动进入 {city} 的日历；Social Layer 上的修改、取消随之同步", { city: c.name, $key: true })}
      </p>
      <p className="sl-sheet-meta">{t("此服务器代你签名，你卸任后自动停止", { $key: true })}</p>
      <div className="sl-sheet-acts">
        <button type="button" className="sl-sheet-btn primary" disabled={busy} onClick={yes}>
          {t("开启", { $ctx: "按钮：开启自动收入" })}
        </button>
        <button type="button" className="sl-sheet-btn" onClick={onClose}>
          {t("取消")}
        </button>
      </div>
    </Sheet>
  );
}

/* 停止：写明收进来的留着 */
export function StopSheet({
  c,
  f,
  n,
  autoOff,
  onClose,
  t,
}: {
  readonly c: City;
  readonly f: SolaFollow;
  readonly n: number;
  readonly autoOff: SolaFace["autoOff"];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const yes = async (): Promise<void> => {
    setBusy(true);
    try {
      await autoOff(c, f);
      onClose();
    } catch (x) {
      setBusy(false);
      setErr(said(x));
    }
  };
  return (
    <Sheet
      open
      onOpenChange={shut(onClose)}
      title={t("停止自动收入？")}
      closeLabel={t("取消")}
      closable={!busy}
      error={err}
      className="sl-sheet"
    >
      <p className="sl-sheet-meta">{t("已收入的 {n} 场保留在日历中", { n })}</p>
      <div className="sl-sheet-acts">
        <button type="button" className="sl-sheet-btn danger" disabled={busy} onClick={yes}>
          {t("停止", { $ctx: "按钮：停止自动收入" })}
        </button>
        <button type="button" className="sl-sheet-btn" onClick={onClose}>
          {t("取消")}
        </button>
      </div>
    </Sheet>
  );
}
