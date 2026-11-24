/* 一个人的页面：名字、印纹、几个专题几件素材；查看「专题」（这个人的专题，本人多一格「新建专题」）或「素材」（这个人分享的，#515：按分享者，不按添加者）。
   格子：素材按种类画（图、链接、录音、文件、文字），下面两行是名字、分享者和什么时候；专题写名字、主人、件数、什么时候更新的。 */
import { Unsent } from "@pol/ui-kit/unsent";
import type { ReactNode } from "react";
import type { Archive, ArchivePref, Block, Chan } from "../model.ts";
import { AudioCell, sharerName, visOf } from "./block.tsx";
import type { ArchiveProps, Names, T } from "./face.ts";
import { blockHref } from "./home.tsx";
import { linkParts } from "./lib/link.ts";
import { ago, Head, LinkIcon, Meta, Mine, PersonMark, Pic, PlusIcon, Seg } from "./parts.tsx";
import { docLabel } from "./sections.tsx";

type UseFile = ArchiveProps["useFile"];

/* ---------- 格子（一个人的页面上） ---------- */
function BlockCell({
  b,
  chan,
  w,
  names,
  useFile,
  t,
}: {
  readonly b: Block;
  readonly chan?: string;
  readonly w: Archive;
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const lp = b.kind === "link" ? linkParts(b) : null;
  const box =
    b.kind === "image" && b.pic ? (
      <Pic useFile={useFile} b={b} alt={b.title} loading="lazy" draggable={false} />
    ) : b.kind === "link" && lp ? (
      <div className={`ar-link${b.pic ? " pic" : ""}`}>
        {b.pic ? <Pic useFile={useFile} b={b} className="ar-link-i" alt="" loading="lazy" draggable={false} /> : null}
        <span className="ar-link-h">
          <LinkIcon />
          {b.site || lp.host}
        </span>
        <span className="ar-link-t">{lp.main}</span>
      </div>
    ) : b.kind === "audio" ? (
      <AudioCell b={b} tapes={w.tapes} />
    ) : b.kind === "file" ? (
      <div className="ar-deck ar-file">
        {b.pic ? (
          <Pic useFile={useFile} b={b} alt={b.title} loading="lazy" draggable={false} />
        ) : (
          <span className="ar-deck-t">{b.title}</span>
        )}
        <span className="ar-deck-n">{[docLabel(b), t("{n} 页", { n: b.pages })].join(" · ")}</span>
      </div>
    ) : (
      <div className="ar-text">{b.body || b.title}</div>
    );
  /* 格子下面两行：名字（文字素材的名字就是它的第一行，已经在格子里了，不再写一遍），分享者（#515，不写添加者）、什么时候 */
  const name = b.kind === "text" ? "" : b.kind === "link" ? "" : b.title || (b.kind === "image" ? t("图片") : "");
  return (
    <a className={`ar-cell ar-block k-${b.kind}${b.state === "hide" ? " hid" : ""}`} href={blockHref(b.id, chan)}>
      <div className="ar-box">
        {box}
        {b.state === "hide" ? <span className="ar-hid">{t("已隐藏")}</span> : null}
      </div>
      <div className="ar-cap">
        {name ? <span className="t">{name}</span> : null}
        <span className="h">
          {b.private ? <Mine t={t} /> : null}
          {`${sharerName(b.sharer, names)} · ${ago(b.at)}`}
          <Unsent pending={!!b.pending} />
        </span>
      </div>
    </a>
  );
}

function ChanCell({ c, names, t }: { readonly c: Chan; readonly names: Names; readonly t: T }): ReactNode {
  return (
    <a className={`ar-cell ar-chan vis-${visOf(c)}`} href={`/archive/c/${c.id}`}>
      <div className="ar-box">
        <div className="ar-chan-t">{c.title || t("未命名")}</div>
        <div className="ar-chan-f">
          <Meta
            items={[
              <b key="by" className="ar-chan-by">
                {c.byName || names.of(c.by)}
              </b>,
              t("{n} 件", { n: c.list.length }),
              ago(c.updated),
            ]}
          />
        </div>
      </div>
    </a>
  );
}

const NewCell = ({ label, onClick }: { readonly label: string; readonly onClick: () => void }): ReactNode => (
  <button type="button" className="ar-cell ar-new" onClick={onClick}>
    <div className="ar-box">
      <PlusIcon />
      <span>{label}</span>
    </div>
  </button>
);

export function Person({
  w,
  id,
  pref,
  setPref,
  onNew,
  names,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly id: string;
  readonly pref: ArchivePref;
  readonly setPref: (key: "person", value: string) => void;
  readonly onNew: () => void;
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const chans = [...w.chans.values()]
    .filter((c) => (c.kind === "channel" || c.kind === "set") && c.by === id)
    .sort((a, b) => b.updated - a.updated);
  const mine = id === w.me;
  /* 这个人分享的素材（#515：按分享者，不按添加者） */
  const blocks = [...w.blocks.values()].filter((b) => "by" in b.sharer && b.sharer.by === id && b.may.see).sort((a, b) => b.at - a.at);
  const look = pref.person || "chans";
  /* 一个人的简介：pol 还没有人的资料卡 */
  return (
    <>
      <Head
        title={names.of(id)}
        date={
          <span className="ar-avatar">
            <PersonMark did={id} size={44} />
          </span>
        }
        meta={
          <Meta
            items={[
              <span key="chans">
                {t("专题")} {t("{n} 个", { n: chans.length, $ctx: "信息栏：专题数" })}
              </span>,
              <span key="blocks">
                {t("素材")} {t("{n} 件", { n: blocks.length })}
              </span>,
            ]}
          />
        }
      >
        <a className="btn" href={`/@${id.slice(0, 16)}`}>
          {mine ? t("你的花园") : t("花园", { $ctx: "按钮：去这个人的花园（个人主页）" })}
        </a>
      </Head>
      <div className="ar-tools">
        <Seg
          label={t("查看")}
          items={[
            ["chans", t("专题")],
            ["blocks", t("素材")],
          ]}
          on={look}
          pick={(v) => setPref("person", v)}
        />
      </div>
      <div className="ar-grid">
        {look === "blocks"
          ? blocks.map((b) => <BlockCell key={`b${b.id}`} b={b} w={w} names={names} useFile={useFile} t={t} />)
          : [
              ...(mine ? [<NewCell key="new" label={t("新建专题")} onClick={onNew} />] : []),
              ...chans.map((c) => <ChanCell key={`c${c.id}`} c={c} names={names} t={t} />),
            ]}
      </div>
      {look === "chans" && !chans.length && !mine ? <p className="ar-none">{t("暂无专题")}</p> : null}
      {look === "blocks" && !blocks.length ? <p className="ar-none">{t("暂无内容")}</p> : null}
    </>
  );
}
