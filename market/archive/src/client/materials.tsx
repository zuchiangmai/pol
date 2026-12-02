import type { MainProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useMemo, useState } from "react";
import type { Archive, ArchivePref, Block, Chan } from "../model.ts";
import { type AddApi, AddSheet } from "./add.tsx";
import { cityFor } from "./ai.ts";
import { named, sharerName } from "./block.tsx";
import type { ArchiveFace, Names, T } from "./face.ts";
import { linkParts } from "./lib/link.ts";
import { blockHrefOf, chanHref, chanHrefById } from "./lib/routes.ts";
import { viewOnly } from "./lib/shut.ts";
import { clock } from "./lib/tape.ts";
import { Pic, PlusIcon } from "./parts.tsx";
import { docLabel } from "./sections.tsx";
import { type TidyApi, TidyFooter } from "./tidy.tsx";
import "./archive.css";

/** What the block's registration hands it (index.ts): the archive, preferences, names, and in-place intake actions. */
export interface MaterialsFace {
  readonly hooks: {
    readonly archive: Source<Archive>;
    readonly pref: Source<ArchivePref>;
    readonly names: Source<Names>;
  };
  readonly setPref: ArchiveFace["setPref"];
  readonly add: ArchiveFace["add"];
  readonly card: ArchiveFace["card"];
  readonly preview: ArchiveFace["preview"];
  readonly unpreview: ArchiveFace["unpreview"];
  readonly tidy: ArchiveFace["tidy"];
  readonly firstPage: ArchiveFace["firstPage"];
}

export type MaterialsProps = MainProps<MaterialsFace, "archive"> & {
  readonly variant?: "public" | "manage";
};

const chanOf = (w: Archive, sub: string): Chan | undefined =>
  w.chans.get(sub) ?? [...w.chans.values()].find((c) => c.kind === "event" && c.ref === sub);

function Thumb({
  w,
  c,
  b,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly c: Chan;
  readonly b: Block;
  readonly useFile: MaterialsProps["useFile"];
  readonly t: T;
}): ReactNode {
  const href = blockHrefOf(w, b.id, c.id);
  const unsent = b.pending ? (
    <span className="arm-unsent">
      <Unsent pending />
    </span>
  ) : null;
  if (b.kind === "image" && b.pic)
    return (
      <a className="arm-t" href={href}>
        <Pic useFile={useFile} b={b} alt={b.title} loading="lazy" />
        {unsent}
      </a>
    );
  if (b.kind === "video")
    return (
      <a className="arm-t vid" href={href}>
        <Pic
          useFile={useFile}
          b={b}
          alt={b.title}
          loading="lazy"
          fallback={
            <span className="arm-vid-ph">
              <b>{b.title || t("视频")}</b>
            </span>
          }
        />
        <span className="arm-vid-b" aria-hidden="true">
          <i />
          {b.dur ? <b>{clock(b.dur)}</b> : null}
        </span>
        {unsent}
      </a>
    );
  if (b.kind === "audio")
    return (
      <a className="arm-t aud" href={href}>
        <span>
          <i />
          <b>{clock(b.dur)}</b>
        </span>
        {unsent}
      </a>
    );
  if (b.kind === "report")
    return (
      <a className="arm-t txt" href={href}>
        <span>
          <b>{b.title || t("现场")}</b>
          {b.body ? `\n${b.body}` : ""}
        </span>
        {unsent}
      </a>
    );
  if (b.kind === "file") {
    const n = [docLabel(b), t("{n} 页", { n: b.pages })].join(" · ");
    return b.pic ? (
      <a className="arm-t dk" href={href}>
        <Pic useFile={useFile} b={b} alt={b.title} loading="lazy" />
        <b>{n}</b>
        {unsent}
      </a>
    ) : (
      <a className="arm-t txt dk" href={href}>
        <span>
          {b.title}
          <br />
          <b>{n}</b>
        </span>
        {unsent}
      </a>
    );
  }
  return (
    <a className="arm-t txt" href={href}>
      <span>{b.body || b.title}</span>
      {unsent}
    </a>
  );
}

function LinkLine({ w, c, b }: { readonly w: Archive; readonly c: Chan; readonly b: Block }): ReactNode {
  const lp = linkParts(b);
  return (
    <a className="arm-lk" href={blockHrefOf(w, b.id, c.id)}>
      <div className="arm-lk-t">
        <b>{lp.main}</b>
        <Unsent pending={!!b.pending} />
      </div>
      <span>{b.site || lp.host}</span>
    </a>
  );
}

export function Materials(props: MaterialsProps): ReactNode {
  const {
    useArchive,
    usePref,
    useNames,
    useCity,
    useFile,
    setPref,
    add,
    card,
    preview,
    unpreview,
    tidy,
    firstPage,
    go,
    toast,
    sub,
    variant,
    t,
  } = props;
  const read = useArchive((a) => a);
  const closed = useCity((c) => c.closed !== undefined);
  const w = useMemo(() => (closed ? viewOnly(read) : read), [read, closed]);
  const pref = usePref((p) => p);
  const names = useNames((n) => n);
  const [adding, setAdding] = useState(0);

  const addApi: AddApi = useMemo(
    () => ({
      dests: (keep) => w.dests.filter((d) => d.open || d.id === keep),
      have: (chanId) => {
        const x = w.chans.get(chanId);
        if (!x) return [];
        return x.list
          .map((k) => (k.block !== undefined ? w.blocks.get(k.block) : undefined))
          .filter((b): b is Block => !!b && b.kind === "link" && b.may.see)
          .map((b) => b.url);
      },
      card,
      addItem: add,
      me: w.me,
      people: (chanId) => {
        const x = w.chans.get(chanId);
        return named([...new Set([w.me, ...(x && x.city !== "" ? w.residents : [])].filter((p) => p !== ""))], w.me, names);
      },
      sharerName: (s) => sharerName(s, names),
      preview,
      unpreview,
    }),
    [w, names, card, add, preview, unpreview],
  );

  const c = sub ? chanOf(w, sub) : undefined;
  const items =
    c?.kind === "event"
      ? c.list
          .map((x) => (x.block !== undefined ? w.blocks.get(x.block) : undefined))
          .filter((b): b is Block => !!b && b.state === "open" && !b.private)
      : [];
  if (!c || (!items.length && !c.may.add)) return null;
  const shut = closed && sub && chanOf(read, sub)?.may.add ? <p className="arm-hint">{t("这座城已关闭，不能再添加或更改内容。")}</p> : null;

  const tidyApi: TidyApi = {
    on: pref.tidy !== false,
    setOn: (on) => void setPref("tidy", on).catch(() => undefined),
    able: (dest) => {
      const city = cityFor(w, dest);
      return city !== "" && w.residents.includes(w.me) && city === w.ai;
    },
    run: (dest, list, texts, ok) => tidy(cityFor(w, dest), list, texts, ok),
    firstPage,
  };

  const shown = items.slice(0, 6);
  const thumbs = shown.filter((b) => b.kind !== "link");
  const links = shown.filter((b) => b.kind === "link");
  const openAdd = (): void => setAdding((n) => n + 1);
  const sheet =
    adding && !closed ? (
      <AddSheet
        key={adding}
        locked
        api={addApi}
        dest={c.id}
        onClose={() => setAdding(0)}
        onAdded={(n) => {
          setAdding(0);
          toast(t("已添加 {n} 件", { n }));
        }}
        onSee={(to) => {
          setAdding(0);
          go(chanHrefById(w, to));
        }}
        footer={(tray) => <TidyFooter api={tidyApi} {...tray} t={t} />}
        t={t}
      />
    ) : null;

  const grid = (
    <>
      {thumbs.length ? (
        <div className="arm-g">
          {thumbs.map((b) => (
            <Thumb key={b.id} w={w} c={c} b={b} useFile={useFile} t={t} />
          ))}
        </div>
      ) : null}
      {links.length ? (
        <div className="arm-lks">
          {links.map((b) => (
            <LinkLine key={b.id} w={w} c={c} b={b} />
          ))}
        </div>
      ) : null}
    </>
  );

  if (variant === "manage") {
    return (
      <section className="arm arm-panel">
        <div className="arm-mh">
          <div className="arm-mh-t">
            <h3>{t("素材")}</h3>
          </div>
          <div className="arm-acts">
            {items.length ? (
              <a className="arm-all" href={chanHref(w, c)}>
                {t("全部 {n}", { n: items.length })}
              </a>
            ) : null}
            {c.may.add ? (
              <Button variant={items.length ? "secondary" : "primary"} className="arm-mbtn" onClick={openAdd}>
                <PlusIcon />
                <span>{t("添加素材")}</span>
              </Button>
            ) : null}
          </div>
        </div>
        {items.length ? (
          <div className="arm-mbody">{grid}</div>
        ) : (
          <p className="arm-hint">{t("上传现场照片、讲义、链接或 50MB 内短视频，公开页同步可见")}</p>
        )}
        {shut}
        {sheet}
      </section>
    );
  }

  return (
    <div className="arm">
      <div className="arm-h">
        <h4>{t("素材")}</h4>
        <div className="arm-acts">
          {c.may.add ? (
            <button type="button" className="arm-add" onClick={openAdd}>
              <PlusIcon />
              <span>{t("添加素材")}</span>
            </button>
          ) : null}
          {items.length ? (
            <a className="arm-all" href={chanHref(w, c)}>
              {t("全部 {n}", { n: items.length })}
            </a>
          ) : null}
        </div>
      </div>
      {items.length ? (
        grid
      ) : (
        <button type="button" className="arm-empty" onClick={openAdd}>
          {t("上传现场照片、讲义、链接或 50MB 内短视频")}
        </button>
      )}
      {shut}
      {sheet}
    </div>
  );
}
