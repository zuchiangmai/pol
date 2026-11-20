/* 一场活动、一个专题的一页（#490），页头下面的部分：按种类分节，顺序固定：纪要 → 录音 → 图片 → 文件 → 链接 → 文字；
   仅协调者可添加的专题最后多一节「活动和专题」（首页那种行）。Each section's heading carries its count; there is no row of jump chips.
   分哪几节、每节哪几件在 lib/shelf.ts 的 sectionsOf；这里只画。
   录音一行一条（播放键、名称、时长、波形）；图片按原比例等高成行；链接是带预览图的行（no picture: the words alone）；文字是标题加两行。
   「选择」的时候点一件是选中、不是打开（左上角一个圈）；已隐藏的淡一点、左上角一个小标记；不公开的带一把锁。 */
import { fmt } from "@pol/ui/helpers";
import { Unsent } from "@pol/ui-kit/unsent";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { useMemo } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import type { ArchiveProps, T } from "./face.ts";
import { blockHref, KindIcon, nameOf, PlayIcon, ratioOf, ShelfRow, Wave } from "./home.tsx";
import { linkParts } from "./lib/link.ts";
import { rowOf, type Section, type SectionKey, sectionsOf } from "./lib/shelf.ts";
import { clock as lengthOf } from "./lib/tape.ts";
import { Pic } from "./parts.tsx";

const LOCK = (
  <svg className="ar-ic" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 11h16v10H4zM8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);
const secName = (s: Section, t: T): string =>
  ({
    minutes: t("纪要"),
    rec: t("录音"),
    image: t("图片"),
    file: t("文件"),
    link: t("链接"),
    text: t("文字"),
    sub: t("活动和专题"),
  })[s.key as SectionKey];

type Pick = ((id: string) => void) | undefined;
type ItemProps = {
  readonly b: Block;
  readonly c: Chan;
  readonly pick: Pick;
  readonly sel: ReadonlySet<string> | null;
  readonly className: string;
  readonly style?: CSSProperties;
  readonly t: T;
  readonly children: ReactNode;
};
/* 一件：平时是去它那一页的链接；选的时候点一下是选中 */
function Item({ b, c, pick, sel, className, style, t, children }: ItemProps): ReactNode {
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

type Body = {
  readonly w: Archive;
  readonly c: Chan;
  readonly pick: Pick;
  readonly sel: ReadonlySet<string> | null;
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
};

/* 文件的一张小卡：封面，名字，一行种类、页数 */
function DeckCard({
  b,
  c,
  pick,
  sel,
  useFile,
  t,
  docLabel,
}: Omit<Body, "w"> & { readonly b: Block; readonly docLabel: string }): ReactNode {
  const meta = [docLabel || t("文件"), t("{n} 页", { n: b.pages || 0 })].filter(Boolean).join(" · ");
  return (
    <Item b={b} c={c} pick={pick} sel={sel} className="ar-dkc" t={t}>
      {b.pic ? <Pic useFile={useFile} b={b} className="cov" alt="" loading="lazy" draggable={false} /> : <span className="cov" />}
      <span className="ar-dkc-t">
        <b>{nameOf(b, c, t)}</b>
        <small>{meta}</small>
      </span>
    </Item>
  );
}

/** A document's kind as its file says: PDF or PPTX. */
export const docLabel = (b: Block): string => (b.files?.[0]?.type === "application/pdf" ? "PDF" : b.files?.[0] ? "PPTX" : "");

/* 文字：标题加正文的头两行（正文以标题开头的，标题那一截不再写一遍） */
const restOf = (b: Block): string => {
  const body = (b.body || "").trim();
  const title = (b.title || "").trim();
  return title && body.startsWith(title) ? body.slice(title.length).trim() : body;
};

export function ChanBody({ w, c, pick, sel, useFile, t }: Body): ReactNode {
  const secs = useMemo(() => sectionsOf(w, c), [w, c]);
  const p = { c, pick, sel, useFile, t };
  const body = (s: Section): ReactNode => {
    switch (s.key) {
      case "rec":
        return (
          <>
            {s.items.map((a) => (
              <div key={a.id} className="ar-rec">
                <Item b={a} c={c} pick={pick} sel={sel} className="ar-rec-main" t={t}>
                  <span className="ar-rec-play">
                    <PlayIcon />
                  </span>
                  <b className="ar-rec-t">{nameOf(a, c, t)}</b>
                  <span className="ar-rec-dur">{lengthOf(a.dur || 0)}</span>
                  <span className="ar-rec-wave">
                    <Wave tapes={w.tapes} b={a} n={120} />
                  </span>
                </Item>
              </div>
            ))}
          </>
        );
      case "image":
        return (
          <div className="ar-gal">
            {s.items.map((b) => (
              <Item
                key={b.id}
                b={b}
                c={c}
                pick={pick}
                sel={sel}
                className="ar-gal-i"
                style={{ "--ar": ratioOf(b, 0.6, 2.2) } as CSSProperties}
                t={t}
              >
                {b.pic ? (
                  <Pic useFile={useFile} b={b} alt={b.title} loading="lazy" draggable={false} />
                ) : (
                  <span className="ar-gal-none">{nameOf(b, c, t)}</span>
                )}
                {b.title && b.pic ? <span className="cap">{b.title}</span> : null}
              </Item>
            ))}
          </div>
        );
      case "file":
        return (
          <div className="ar-decks">
            {s.items.map((b) => (
              <DeckCard key={b.id} {...p} b={b} docLabel={docLabel(b)} />
            ))}
          </div>
        );
      case "link":
        return (
          <div className="ar-lks">
            {s.items.map((b) => (
              /* With no card picture the row is the words alone: no empty picture box */
              <Item key={b.id} b={b} c={c} pick={pick} sel={sel} className={b.pic ? "ar-lk" : "ar-lk bare"} t={t}>
                {b.pic ? (
                  <span className="ar-lk-pic">
                    <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} />
                  </span>
                ) : null}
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
      case "minutes":
      case "text":
        return (
          <div className="ar-txs">
            {s.items.map((b) => (
              <Item key={b.id} b={b} c={c} pick={pick} sel={sel} className={`ar-tx${s.key === "minutes" ? " min" : ""}`} t={t}>
                <b>{b.title || nameOf(b, c, t)}</b>
                {restOf(b) ? <span>{restOf(b)}</span> : null}
              </Item>
            ))}
          </div>
        );
      case "sub":
        return (
          <div className="ar-subs">
            {(s.subs || []).map((x) => (
              <ShelfRow key={x.id} row={rowOf(w, x)} tapes={w.tapes} useFile={useFile} t={t} />
            ))}
          </div>
        );
      default:
        return null;
    }
  };
  if (!secs.length) return null;
  // Each section's heading says what it holds and how many; no row of chips above repeats them.
  return (
    <>
      {secs.map((s) => (
        <section key={s.key} id={`ar-s-${s.key}`} className={`ar-sec k-${s.key}`}>
          <h3>
            {secName(s, t)}
            <span className="n">{fmt.number(s.n)}</span>
          </h3>
          {body(s)}
        </section>
      ))}
    </>
  );
}
