import { Qr } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type CoverChoice, CREW_MAX, type Ev, GUESTS_MAX, MODS_MAX } from "../model.ts";
import { eventKeyOf, venueQrOf } from "../select.ts";
import { COPY, OUT } from "./icons.tsx";
import { cityOf, coverOf, type Dump, errorText, evSlug, type Kit, residents } from "./kit.ts";
import { hueOf, MOTIF_NAMES, MOTIFS, mapLinks, matchNames, motifOf, pickable, TINT_NAMES, TINTS } from "./lib/ev.ts";
import { SHORT_ID, shortlist, twins } from "./lib/people.ts";
import { snapOfKit } from "./manage/ui.tsx";
import { Mark } from "./parts.tsx";

/** The style of a poster: its ground (a key of TINTS, "" for the id's) and its pattern. */
export interface Style {
  readonly tint: string;
  readonly motif: string;
}
type CoverPick = { readonly file: File } | { readonly file?: undefined; readonly id: string };

/** Which sheet is open, with what it is about. */
export type SheetSpec =
  | { readonly kind: "invite"; readonly e: Ev }
  | { readonly kind: "checkin-qr"; readonly e: Ev }
  | { readonly kind: "scan" }
  | { readonly kind: "map"; readonly place: string }
  | { readonly kind: "cover"; readonly e: Ev }
  | { readonly kind: "style"; readonly e: Ev }
  | { readonly kind: "people"; readonly e: Ev; readonly key: "crew" | "guests" }
  | { readonly kind: "speaker"; readonly e: Ev; readonly i: number }
  | { readonly kind: "dump"; readonly dump: Dump };

/** The sheet open now, if one is. */
export function Sheets({ k, spec, close }: { readonly k: Kit; readonly spec: SheetSpec | null; readonly close: () => void }): ReactNode {
  if (!spec) return null;
  const p = { k, close };
  switch (spec.kind) {
    case "invite":
      return <Invite {...p} e={spec.e} />;
    case "checkin-qr":
      return <CheckinQrSheet {...p} e={spec.e} />;
    case "scan":
      return <Scan {...p} />;
    case "map":
      return <MapSheet {...p} place={spec.place} />;
    case "cover":
      return <CoverSheet {...p} e={spec.e} />;
    case "style":
      return <EventStyle {...p} e={spec.e} />;
    case "people":
      return <People {...p} id={spec.e.id} which={spec.key} />;
    case "speaker":
      return <SpeakerSheet {...p} e={spec.e} i={spec.i} />;
    case "dump":
      return <DumpSheet {...p} dump={spec.dump} />;
  }
}

type Props = { readonly k: Kit; readonly close: () => void };

function Paper({
  k,
  close,
  title,
  err = "",
  children,
}: Props & { readonly title: string; readonly err?: string; readonly children: ReactNode }): ReactNode {
  return (
    <Sheet
      tone="warm"
      open
      onOpenChange={(on) => (on ? undefined : close())}
      title={title}
      closeLabel={k.t("关闭")}
      {...(err ? { error: err } : {})}
      className="ev-sheet"
    >
      {children}
    </Sheet>
  );
}

function Invite({ k, close, e }: Props & { readonly e: Ev }): ReactNode {
  const { t } = k;
  const url = k.a.publicUrl(`/events/${evSlug(k, e)}`);
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(url)) k.toast(t("已复制"));
    else k.toast(t("复制失败"), true);
  };
  return (
    <Paper k={k} close={close} title={e.title || t("邀请")}>
      <div className="ev-qr-box big">
        <Qr value={url} className="ev-qr" />
      </div>
      <p className="ev-sheet-meta center">{t("居民请使用应用内的「扫码」，无需重新登录")}</p>
      <div className="ev-sheet-acts center">
        <button type="button" className="ev-sbtn primary" onClick={copy}>
          {t("复制链接")}
        </button>
        {k.a.canShare() ? (
          <button type="button" className="ev-sbtn" onClick={() => void k.a.share(e.title, url)}>
            {t("分享")}
          </button>
        ) : null}
        <button type="button" className="ev-slink" onClick={close}>
          {t("关闭")}
        </button>
      </div>
    </Paper>
  );
}

function CheckinQrSheet({ k, close, e }: Props & { readonly e: Ev }): ReactNode {
  const { t } = k;
  const venue = venueQrOf(snapOfKit(k), eventKeyOf(e));
  if (!venue.ok)
    return (
      <Paper k={k} close={close} title={t("现场签到码")} err={errorText(venue.error)}>
        {null}
      </Paper>
    );
  const url = k.a.publicUrl(venue.data.payload);
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(url)) k.toast(t("已复制"));
    else k.toast(t("复制失败"), true);
  };
  return (
    <Paper k={k} close={close} title={t("现场签到码")}>
      <div className="ev-qr-box big">
        <Qr value={url} className="ev-qr" />
      </div>
      <p className="ev-sheet-meta center">{t("在现场投屏或打印展示，来宾扫码即可自助签到")}</p>
      <div className="ev-sheet-acts center">
        <button type="button" className="ev-sbtn primary" onClick={copy}>
          {t("复制链接")}
        </button>
        <button type="button" className="ev-slink" onClick={close}>
          {t("关闭")}
        </button>
      </div>
    </Paper>
  );
}

const APP_LINK = /^\/(events|poap|live|archive|passport|kiln|agora|garden|friends|embassy|clock|zutalk|health)(\/[^\s]*)?$/;
const TICKET = "os:ticket:";
function Scan({ k, close }: Props): ReactNode {
  const { t } = k;
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const done = useRef(false);
  const openLink = (s: string): boolean => {
    let u: URL;
    try {
      u = new URL(s.trim());
    } catch {
      return false;
    }
    const path = u.pathname.replace(/\/+$/, "");
    const join = /^\/(?:passport\/)?join\/([^/\s?#]+)$/.exec(path);
    if (!/^https?:$/.test(u.protocol) || !(join || APP_LINK.test(path))) return false;
    if (k.a.ours(u.href)) k.go(join ? `/passport/join/${join[1]}${u.hash}` : path + u.search);
    else k.a.openOutside(u.href);
    return true;
  };
  const took = (s: string): true | string => {
    if (openLink(s)) return true;
    const link = /\/events\/([^?\s#]+)(\?[^\s#]*)?/.exec(s);
    if (link?.[1]) {
      k.go(`/events/${decodeURIComponent(link[1])}${link[2] ?? ""}`);
      return true;
    }
    if (s.startsWith(TICKET)) return t("此码应由发起人扫描");
    return t("不是活动的码");
  };
  const take = (s: string): void => {
    if (done.current) return;
    const r = took(s.trim());
    if (r === true) {
      done.current = true;
      close();
    } else setErr(r || t("此码无效"));
  };
  const takeRef = useRef(take);
  takeRef.current = take;
  const cam = useCallback((node: HTMLDivElement | null) => (node ? k.a.lens(node, (s) => takeRef.current(s)) : undefined), [k.a.lens]);
  const ok = (): void => {
    if (code.trim()) take(code);
    else setErr(t("请先粘贴"));
  };
  return (
    <Paper k={k} close={close} title={t("扫码")} err={err}>
      <div className="cam" ref={cam} />
      <div className="ev-scan-row">
        <input
          className="ev-sheet-in"
          placeholder={t("粘贴码")}
          autoComplete="off"
          aria-label={t("粘贴码")}
          value={code}
          onChange={(x) => {
            setCode(x.target.value);
            setErr("");
          }}
          onKeyDown={(x) => {
            if (x.key === "Enter") ok();
          }}
        />
        <button type="button" className="ev-sbtn primary" onClick={ok}>
          {t("确定")}
        </button>
      </div>
    </Paper>
  );
}

function MapSheet({ k, close, place }: Props & { readonly place: string }): ReactNode {
  const { t } = k;
  const name = place.trim().replace(/\s+/g, " ");
  const [osm, g] = mapLinks(place);
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(name)) {
      k.toast(t("已复制"));
      close();
    } else k.toast(t("复制失败"), true);
  };
  const row = (href: string, mark: ReactNode, cls: string, title: string, sub: string): ReactNode => (
    <li>
      <a className="ev-map-go" href={href} target="_blank" rel="noopener noreferrer" onClick={close}>
        <span className={`ev-map-mark ${cls}`}>{mark}</span>
        <span className="ev-map-t">
          <b>{title}</b>
          {sub ? <span>{sub}</span> : null}
        </span>
        {OUT}
      </a>
    </li>
  );
  return (
    <Paper k={k} close={close} title={name}>
      <ul className="ev-map-pick">
        {osm ? row(osm.href, "OSM", "osm", "OpenStreetMap", t("开源地图")) : null}
        {g ? row(g.href, "G", "g", t("Google 地图"), "") : null}
        <li>
          <button type="button" className="ev-map-go" onClick={copy}>
            <span className="ev-map-mark">{COPY}</span>
            <span className="ev-map-t">
              <b>{t("复制地点")}</b>
            </span>
          </button>
        </li>
      </ul>
    </Paper>
  );
}

function CoverSheet({ k, close, e }: Props & { readonly e: Ev }): ReactNode {
  const [pics, setPics] = useState<readonly CoverChoice[]>([]);
  const evRef = useRef(e);
  evRef.current = e;
  useEffect(() => {
    void e.id;
    let gone = false;
    k.a.covers(evRef.current).then(
      (list) => {
        if (!gone) setPics(list);
      },
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [e.id, k.a.covers]);
  const pick = (got: CoverPick): void => {
    const run = async (): Promise<void> => {
      if (got.file) await k.a.uploadCover(e, await k.a.picture(got.file));
      else if (got.id !== e.cover) await k.a.edit(e, { cover: got.id });
    };
    run().catch((x: unknown) => k.toast((x as Error).message, true));
  };
  return <CoverPicker k={k} close={close} pics={pics} on={e.cover} has={!!e.cover} pick={pick} />;
}

function CoverPicker({
  k,
  close,
  pics,
  on,
  has,
  pick,
}: Props & {
  readonly pics: readonly CoverChoice[];
  readonly on: string;
  readonly has: boolean;
  readonly pick: (got: CoverPick) => void;
}): ReactNode {
  const { t } = k;
  const file = useRef<HTMLInputElement>(null);
  const got = (x: CoverPick): void => {
    close();
    pick(x);
  };
  return (
    <Paper k={k} close={close} title={t("封面")}>
      <div className="ev-cov-up">
        <button type="button" className="ev-sbtn primary" onClick={() => file.current?.click()}>
          {t("选择图片")}
        </button>
        <input
          ref={file}
          type="file"
          accept="image/*"
          hidden
          onChange={(x) => {
            const f = x.target.files?.[0];
            if (f) got({ file: f });
          }}
        />
      </div>
      {pics.length ? (
        <>
          <h4 className="ev-cov-h">{t("或从档案馆里挑一张")}</h4>
          <div className="ev-covers">
            {pics.map((b) => (
              <ArchivePicture key={b.id} k={k} b={b} on={b.id === on} pick={() => got({ id: b.id })} />
            ))}
          </div>
        </>
      ) : null}
      <div className="ev-sheet-acts">
        {has ? (
          <button type="button" className="ev-slink" onClick={() => got({ id: "" })}>
            {t("移除封面")}
          </button>
        ) : null}
        <button type="button" className="ev-slink" onClick={close}>
          {t("关闭")}
        </button>
      </div>
    </Paper>
  );
}

function ArchivePicture({
  k,
  b,
  on,
  pick,
}: {
  readonly k: Kit;
  readonly b: CoverChoice;
  readonly on: boolean;
  readonly pick: () => void;
}): ReactNode {
  const src = k.useFile(b.id, b.type);
  if (!src) return null;
  return (
    <button type="button" className={`ev-cov${on ? " on" : ""}`} aria-label={b.title || k.t("图片")} onClick={pick}>
      <img src={src} alt="" />
    </button>
  );
}

function EventStyle({ k, close, e }: Props & { readonly e: Ev }): ReactNode {
  const pick = (got: Style): void => {
    const body = {
      ...(got.tint && got.tint !== e.tint ? { tint: got.tint } : {}),
      ...(got.motif !== motifOf(e) ? { motif: got.motif } : {}),
    };
    if (Object.keys(body).length) k.a.edit(e, body).catch((x: unknown) => k.toast((x as Error).message, true));
  };
  return <StylePicker k={k} close={close} cur={{ tint: e.tint, motif: motifOf(e), h: hueOf(e) }} cover={!!coverOf(e)} pick={pick} />;
}

function StylePicker({
  k,
  close,
  cur,
  cover,
  pick,
}: Props & { readonly cur: Style & { readonly h: number }; readonly cover: boolean; readonly pick: (got: Style) => void }): ReactNode {
  const { t } = k;
  const [tint, setTint] = useState(cur.tint || "");
  const [motif, setMotif] = useState(cur.motif || "rings");
  const tints = TINT_NAMES(t);
  const motifs = MOTIF_NAMES(t);
  const h = tint ? (TINTS[tint] ?? cur.h) : cur.h;
  const dice = (): void => {
    const x = randomPair();
    setTint(x.tint);
    setMotif(x.motif);
  };
  return (
    <Paper k={k} close={close} title={t("换样式")}>
      <span className="ev-poster ev-style-prev" data-motif={motif} style={{ "--h": String(h) } as CSSProperties} aria-hidden="true" />
      <h4 className="ev-style-h">{t("底色")}</h4>
      <div className="ev-tints">
        {Object.keys(TINTS).map((key) => (
          <button
            key={key}
            type="button"
            className="ev-tint"
            style={{ "--h": TINTS[key] } as CSSProperties}
            aria-label={tints[key]}
            title={tints[key]}
            aria-pressed={key === tint}
            onClick={() => setTint(key)}
          />
        ))}
      </div>
      <h4 className="ev-style-h">{t("花纹")}</h4>
      <div className="ev-motifs">
        {MOTIFS.map((m) => (
          <button key={m} type="button" className="ev-motif" aria-pressed={m === motif} onClick={() => setMotif(m)}>
            <span className="ev-poster" data-motif={m} style={{ "--h": String(h) } as CSSProperties} aria-hidden="true" />
            <span>{motifs[m]}</span>
          </button>
        ))}
      </div>
      {cover ? <p className="ev-sheet-meta">{t("已有封面图时，海报显示图片")}</p> : null}
      <div className="ev-sheet-acts">
        <button
          type="button"
          className="ev-sbtn primary"
          onClick={() => {
            close();
            pick({ tint, motif });
          }}
        >
          {t("确定")}
        </button>
        <button type="button" className="ev-sbtn" onClick={dice}>
          {t("随机", { $ctx: "Button: randomly change the poster's colors and pattern" })}
        </button>
        <button type="button" className="ev-slink" onClick={close}>
          {t("关闭")}
        </button>
      </div>
    </Paper>
  );
}
const randomPair = (): Style => {
  const tints = Object.keys(TINTS);
  return {
    tint: tints[Math.floor(Math.random() * tints.length)] ?? "teal",
    motif: MOTIFS[Math.floor(Math.random() * MOTIFS.length)] ?? "rings",
  };
};

function People({ k, close, id, which }: Props & { readonly id: string; readonly which: "crew" | "guests" }): ReactNode {
  const { t } = k;
  const crew = which === "crew";
  const going = which === "guests";
  const max = crew ? CREW_MAX : going ? GUESTS_MAX : MODS_MAX;
  const head = crew ? t("记录员") : t("直接加人");
  const [q, setQ] = useState("");
  const [names, setNames] = useState("");
  const [adding, setAdding] = useState(false);
  const [res, setRes] = useState<{
    readonly add: number;
    readonly miss: readonly { readonly name: string; readonly why: string }[];
  } | null>(null);
  const e = k.world.get(id);
  if (!e) return null;
  const listOf = (x: Ev): readonly string[] => (going ? x.guests.filter((who) => x.going.has(who)) : x.crew);
  const pool = (x: Ev): string[] => {
    const city = cityOf(k, x);
    const mine = listOf(x);
    return [...new Set([...mine, ...x.here.keys(), ...x.going.keys(), ...(city ? residents(k) : [])])].filter((who) =>
      pickable(x, who, { city, mine, going }),
    );
  };
  const mine = listOf(e);
  const want = q.trim();
  const { list: people, more } = shortlist(pool(e), {
    want,
    on: (who) => (going ? e.going.has(who) : mine.includes(who)),
    nameOf: (who) => k.nameOf(who),
  });
  const same = twins(people, (who) => k.nameOf(who));
  const flip = async (who: string): Promise<void> => {
    const x = k.a.latest(id) ?? e;
    const list = listOf(x);
    try {
      await k.a.edit(x, { [which]: list.includes(who) ? list.filter((y) => y !== who) : [...list, who] });
    } catch (err) {
      k.toast((err as Error).message, true);
    }
  };
  const add = async (): Promise<void> => {
    const x = k.a.latest(id) ?? e;
    const list = listOf(x);
    const { add: found, miss } = matchNames(names, pool(x), (who) => k.nameOf(who), x.going, max - list.length);
    if (!found.length && !miss.length) return;
    setAdding(true);
    try {
      if (found.length) await k.a.edit(x, { guests: [...list, ...found] });
      setNames("");
      setRes({ add: found.length, miss });
    } catch (err) {
      k.toast((err as Error).message, true);
    } finally {
      setAdding(false);
    }
  };
  const WHY: Readonly<Record<string, string>> = {
    none: t("未找到"),
    many: t("重名，请在下面单独添加"),
    in: t("已报名"),
    full: t("名单已满"),
  };
  return (
    <Paper k={k} close={close} title={head}>
      {going ? (
        <>
          <div className="ev-bulkadd">
            <textarea
              className="ev-sheet-in"
              rows={2}
              placeholder={t("批量添加：多个名字用逗号隔开")}
              aria-label={t("批量添加")}
              value={names}
              onChange={(x) => setNames(x.target.value)}
            />
            <button type="button" className="ev-sbtn primary" disabled={adding} onClick={() => void add()}>
              {t("添加")}
            </button>
          </div>
          {res ? (
            <div className="ev-bulkadd-res">
              <p>
                <b>{t("已添加 {n} 人", { n: res.add })}</b>
                {res.miss.length ? ` · ${t("{n} 人未添加", { n: res.miss.length })}` : ""}
              </p>
              {res.miss.length ? (
                <ul className="ev-plain">
                  {res.miss.map((m) => (
                    <li key={m.name}>
                      <span>{m.name}</span>
                      <span className="m">{WHY[m.why]}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
      <input
        className="ev-sheet-in"
        type="search"
        placeholder={t("搜索名字或账号")}
        autoComplete="off"
        aria-label={t("搜索名字或账号")}
        value={q}
        onChange={(x) => setQ(x.target.value)}
      />
      <ul className="ev-crew">
        {people.length ? (
          <>
            {people.map((who) => {
              const on = going ? e.going.has(who) : mine.includes(who);
              const full = !on && mine.length >= max;
              const self = going && on && !mine.includes(who);
              return (
                <li key={who}>
                  <span className="ev-crew-who">
                    <Mark who={who} size={24} />
                    {k.nameOf(who)}
                    {same.has(who) ? <span className="ev-id">{who.slice(0, SHORT_ID)}</span> : null}
                  </span>
                  {self ? (
                    <span className="ev-tag ok">{t("已报名")}</span>
                  ) : (
                    <button type="button" className={on ? "ev-slink" : "ev-sbtn primary"} disabled={full} onClick={() => void flip(who)}>
                      {on ? t("移除", { $ctx: "Button: stop this person from being a recorder" }) : crew ? t("设为记录员") : t("代为报名")}
                    </button>
                  )}
                </li>
              );
            })}
            {more ? (
              <li className="ev-more">
                <span className="ev-sheet-meta">{t("继续输入名字查找更多")}</span>
              </li>
            ) : null}
          </>
        ) : (
          <li>
            <span className="ev-sheet-meta">{want ? t("未找到") : t("暂无可选的人")}</span>
          </li>
        )}
      </ul>
      <div className="ev-sheet-acts">
        <button type="button" className="ev-slink" onClick={close}>
          {t("完成")}
        </button>
      </div>
    </Paper>
  );
}

function SpeakerSheet({ k, close, e: e0, i }: Props & { readonly e: Ev; readonly i: number }): ReactNode {
  const { t } = k;
  const x0 = e0.agenda[i];
  const [who, setWho] = useState(x0 && !x0.by ? x0.who : "");
  if (!x0) return null;
  const city = cityOf(k, e0);
  const people = [...new Set([k.me, ...(city ? residents(k) : []), ...e0.going.keys(), ...e0.here.keys()])].filter(Boolean);
  const put = async (patch: { readonly who: string; readonly by?: string }): Promise<void> => {
    const e = k.a.latest(e0.id);
    const x = e?.agenda[i];
    if (!e || !x || x.at !== x0.at) {
      k.toast(t("议程已更新，请重新操作"), true);
      return;
    }
    const { by: _, ...rest } = x;
    try {
      await k.a.edit(e, { agenda: e.agenda.map((y, j) => (j === i ? { ...rest, ...patch } : y)) });
      close();
    } catch (err) {
      k.toast((err as Error).message, true);
    }
  };
  return (
    <Paper k={k} close={close} title={t("讲者")}>
      <div className="ev-say">
        <input
          className="ev-sheet-in"
          maxLength={80}
          placeholder={t("填写姓名")}
          value={who}
          autoComplete="off"
          aria-label={t("填写姓名")}
          onChange={(x) => setWho(x.target.value)}
          onKeyDown={(x) => {
            if (x.key === "Enter") void put({ who: who.trim() });
          }}
        />
        <button type="button" className="ev-sbtn primary" onClick={() => void put({ who: who.trim() })}>
          {t("使用", { $ctx: "Button: use the typed name as the speaker" })}
        </button>
      </div>
      <ul className="ev-picks">
        {people.map((id) => (
          <li key={id}>
            <button type="button" className={`ev-pick${x0.by === id ? " on" : ""}`} onClick={() => void put({ by: id, who: k.nameOf(id) })}>
              <Mark who={id} size={24} />
              <span className="ev-pick-name">{k.nameOf(id)}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="ev-sheet-acts">
        {x0.by || x0.who ? (
          <button type="button" className="ev-slink" onClick={() => void put({ who: "" })}>
            {t("不填写", { $ctx: "Button: leave the speaker blank for this segment" })}
          </button>
        ) : null}
        <button type="button" className="ev-slink" onClick={close}>
          {t("取消")}
        </button>
      </div>
    </Paper>
  );
}

function DumpSheet({ k, close, dump }: Props & { readonly dump: Dump }): ReactNode {
  const { t } = k;
  const pre = useRef<HTMLPreElement>(null);
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(dump.text)) {
      k.toast(t("已复制"));
      return;
    }
    const node = pre.current;
    const sel = node?.ownerDocument.getSelection();
    if (node && sel) {
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    k.toast(t("已选中，请手动复制"));
  };
  return (
    <Paper k={k} close={close} title={dump.name}>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long file scrolls by the keyboard too */}
      <pre ref={pre} className="ev-dump" tabIndex={0}>
        {dump.text}
      </pre>
      <div className="ev-sheet-acts">
        <button type="button" className="ev-sbtn primary" onClick={() => void copy()}>
          {t("复制")}
        </button>
        <button type="button" className="ev-slink" onClick={close}>
          {t("关闭")}
        </button>
      </div>
    </Paper>
  );
}
