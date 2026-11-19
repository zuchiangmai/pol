/* 一场活动、一个专题的一页（#490），页头下面的部分：按种类分节，顺序固定：纪要 → 录音与图文稿 → 图片 → 文件 → 链接 → 问答 → 文字；
   仅协调者可添加的专题最后多一节「活动和专题」（首页那种行）。两节以上时，页头下面一排带件数的跳转。
   分哪几节、每节哪几件在 lib/arc-shelf.ts 的 sectionsOf；这里只画。
   录音一行一条（播放键、名称、时长、波形），挂在它上面的图文稿排在它下面；图片按原比例等高成行；链接是带预览图的行；问答是卡片；文字是标题加两行。
   「选择」的时候点一件是选中、不是打开（左上角一个圈）；已隐藏的淡一点、左上角一个小标记；不公开的带一把锁。 */
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { useMemo } from "react";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Unsent } from "../../v02/unsent.tsx";
import { linkParts } from "./lib/arc.js";
import { type BlockLike, type ChanLike, rowOf, type Section, type SectionKey, sectionsOf, type WorldLike } from "./lib/arc-shelf.ts";
import { clock as lengthOf } from "./lib/tape.js";
import { Pic } from "./pic.tsx";
import { type ArcApi, blockHref, KindIcon, nameOf, PlayIcon, ratioOf, ShelfRow, Wave } from "./shelf.tsx";

const t = domain("archive");

const LOCK = (
  <svg className="ar-ic" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 11h16v10H4zM8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);
const secName = (s: Section): string =>
  ({
    minutes: t("纪要"),
    rec: s.items.some((b) => b.kind === "deck") ? t("录音与图文稿") : t("录音"),
    image: t("图片"),
    file: t("文件"),
    link: t("链接"),
    qa: t("问答"),
    text: t("文字"),
    sub: t("活动和专题"),
  })[s.key as SectionKey];

type Pick = ((id: string) => void) | undefined;
type ItemProps = { b: BlockLike; c: ChanLike; pick: Pick; sel: Set<string> | null; className: string; style?: CSSProperties; children: ReactNode };
/* 一件：平时是去它那一页的链接；选的时候点一下是选中 */
function Item({ b, c, pick, sel, className, style, children }: ItemProps) {
  const on = !!sel?.has(b.id);
  const toggle = pick
    ? (e: MouseEvent) => {
        e.preventDefault();
        pick(b.id);
      }
    : undefined;
  const cls = `ar-pick ${className}${pick ? " picking" : ""}${on ? " on" : ""}${b.state === "hide" ? " hid" : ""}`;
  const marks = (
    <>
      {b.private ? (
        <span className="ar-lock" title={t("不公开")}>
          {LOCK}
          <span className="sr">{t("不公开")}</span>
        </span>
      ) : null}
      {b.state === "hide" ? <span className="ar-hid">{t("已隐藏")}</span> : null}
      <Unsent pending={!!b.pending} />
      {pick ? <span className="ar-check" aria-hidden="true" /> : null}
    </>
  );
  /* 选的时候是一个按下去、弹起来的键，平时是链接 */
  if (toggle)
    return (
      <button type="button" className={cls} onClick={toggle} aria-pressed={on} style={style} data-block={b.id}>
        {children}
        {marks}
      </button>
    );
  return (
    <a className={cls} href={blockHref(b.id, c.id)} style={style} data-block={b.id}>
      {children}
      {marks}
    </a>
  );
}

/* 图文稿、文件的一张小卡：封面，名字，一行种类、页数（图文稿还有讲的时段） */
function DeckCard({ api, w, b, c, pick, sel }: { api: ArcApi; w: WorldLike; b: BlockLike; c: ChanLike; pick: Pick; sel: Set<string> | null }) {
  const f = b.kind === "deck" ? api.flipFor(b, w) : null;
  const meta = [
    b.kind === "file" ? api.docLabel(b) || t("文件") : t("图文稿"),
    t("{n} 页", { n: b.pages || 0 }),
    f ? `${lengthOf(f.flips[0][0])}–${lengthOf(f.end)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Item b={b} c={c} pick={pick} sel={sel} className="ar-dkc">
      {b.pic ? <Pic api={api} b={b} className="cov" alt="" loading="lazy" draggable={false} /> : <span className="cov" />}
      <span className="ar-dkc-t">
        <b>{nameOf(b, c)}</b>
        <small>{meta}</small>
      </span>
    </Item>
  );
}

/* 文字：标题加正文的头两行（正文以标题开头的，标题那一截不再写一遍） */
const restOf = (b: BlockLike) => {
  const body = (b.body || "").trim(),
    title = (b.title || "").trim();
  return title && body.startsWith(title) ? body.slice(title.length).trim() : body;
};

export function ChanBody({ api, w, c, pick, sel }: { api: ArcApi; w: WorldLike; c: ChanLike; pick: Pick; sel: Set<string> | null }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, these are the values it is recomputed on
  const secs = useMemo(() => sectionsOf(w, c, { seen: (b) => api.seen(w, b), decksOf: (take) => api.decksOf(take, w) }), [w, c]);
  const p = { api, w, c, pick, sel };
  const body = (s: Section) => {
    switch (s.key) {
      case "rec":
        return (
          <>
            {(s.recs || []).map(({ audio: a, decks }) => (
              <div key={a.id} className="ar-rec">
                <Item b={a} c={c} pick={pick} sel={sel} className="ar-rec-main">
                  <span className="ar-rec-play">
                    <PlayIcon />
                  </span>
                  <b className="ar-rec-t">{nameOf(a, c)}</b>
                  <span className="ar-rec-dur">{lengthOf(a.dur || 0)}</span>
                  <span className="ar-rec-wave">
                    <Wave api={api} b={a} n={120} w={w} />
                  </span>
                </Item>
                {decks.length ? (
                  <span className="ar-rec-decks">
                    {decks.map((d) => (
                      <DeckCard key={d.id} {...p} b={d} />
                    ))}
                  </span>
                ) : null}
              </div>
            ))}
            {s.loose?.length ? (
              <div className="ar-decks loose">
                {s.loose.map((d) => (
                  <DeckCard key={d.id} {...p} b={d} />
                ))}
              </div>
            ) : null}
          </>
        );
      case "image":
        return (
          <div className="ar-gal">
            {s.items.map((b) => (
              <Item key={b.id} b={b} c={c} pick={pick} sel={sel} className="ar-gal-i" style={{ "--ar": ratioOf(b, 0.6, 2.2) } as CSSProperties}>
                {b.pic ? <Pic api={api} b={b} alt={b.title} loading="lazy" draggable={false} /> : <span className="ar-gal-none">{nameOf(b, c)}</span>}
                {b.title && b.pic ? <span className="cap">{b.title}</span> : null}
              </Item>
            ))}
          </div>
        );
      case "file":
        return (
          <div className="ar-decks">
            {s.items.map((b) => (
              <DeckCard key={b.id} {...p} b={b} />
            ))}
          </div>
        );
      case "link":
        return (
          <div className="ar-lks">
            {s.items.map((b) => (
              <Item key={b.id} b={b} c={c} pick={pick} sel={sel} className="ar-lk">
                <span className="ar-lk-pic">{b.pic ? <Pic api={api} b={b} alt="" loading="lazy" draggable={false} /> : <KindIcon k="link" />}</span>
                <span className="ar-lk-m">
                  <b>{linkParts(b).main}</b>
                  {/* 说明（添加时 AI 整理译的那一句，或者作者自己写的） */}
                  {b.body?.trim() ? <span className="ar-lk-d">{b.body.trim()}</span> : null}
                  <span className="ar-lk-site">
                    <KindIcon k="link" />
                    {b.site || linkParts(b).host}
                  </span>
                </span>
              </Item>
            ))}
          </div>
        );
      case "qa":
        return (
          <div className="ar-qas">
            {s.items.map((b) => (
              <Item key={b.id} b={b} c={c} pick={pick} sel={sel} className="ar-qa-card">
                <span className="ar-qa-b">{b.body || b.title}</span>
                {b.ups || b.done ? <small>{`▲ ${fmt.number(b.ups || 0)}${b.done ? ` · ${t("已答")}` : ""}`}</small> : null}
              </Item>
            ))}
          </div>
        );
      case "minutes":
      case "text":
        return (
          <div className="ar-txs">
            {s.items.map((b) => (
              <Item key={b.id} b={b} c={c} pick={pick} sel={sel} className={`ar-tx${s.key === "minutes" ? " min" : ""}`}>
                <b>{b.title || nameOf(b, c)}</b>
                {restOf(b) ? <span>{restOf(b)}</span> : null}
              </Item>
            ))}
          </div>
        );
      case "sub":
        return (
          <div className="ar-subs">
            {(s.subs || []).map((x) => (
              <ShelfRow key={x.id} api={api} row={rowOf(w, x, (b) => api.seen(w, b))} />
            ))}
          </div>
        );
      default:
        return null;
    }
  };
  if (!secs.length) return null;
  return (
    <>
      {secs.length > 1 ? (
        <nav className="ar-jump" aria-label={t("本页素材")}>
          {secs.map((s) => (
            <button key={s.key} type="button" className="ar-chip" onClick={() => document.getElementById(`ar-s-${s.key}`)?.scrollIntoView({ block: "start" })}>
              {secName(s)}
              <span className="n">{fmt.number(s.n)}</span>
            </button>
          ))}
        </nav>
      ) : null}
      {secs.map((s) => (
        <section key={s.key} id={`ar-s-${s.key}`} className={`ar-sec k-${s.key}`}>
          <h3>
            {secName(s)}
            <span className="n">{fmt.number(s.n)}</span>
          </h3>
          {body(s)}
        </section>
      ))}
    </>
  );
}
