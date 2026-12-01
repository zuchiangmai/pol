import { withFrom } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Unsent } from "@pol/ui-kit/unsent";
import type { EventRole, EventSlotOwner } from "@pol-market/events";
import { type ReactNode, useMemo, useState } from "react";
import { mayUpload } from "../fold.ts";
import type { Archive, ArchivePref, Block, Chan } from "../model.ts";
import { type AddApi, AddSheet } from "./add.tsx";
import { cityFor } from "./ai.ts";
import { named, sharerName } from "./block.tsx";
import type { ArchiveFace, Names, T } from "./face.ts";
import { linkParts } from "./lib/link.ts";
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

/** What each of the event's places hands archive's parts: the face, and the event, phase, surface and role it is drawn for. */
export type MaterialsProps = MainProps<MaterialsFace, "archive"> & EventSlotOwner;

const RECORDERS: ReadonlySet<EventRole> = new Set(["host", "steward", "crew"]);

const chanOf = (w: Archive, sub: string): Chan | undefined =>
  w.chans.get(sub) ?? [...w.chans.values()].find((c) => c.kind === "event" && c.ref === sub);

function Thumb({
  c,
  b,
  from,
  useFile,
  t,
}: {
  readonly c: Chan;
  readonly b: Block;
  readonly from: MaterialsProps["from"];
  readonly useFile: MaterialsProps["useFile"];
  readonly t: T;
}): ReactNode {
  const href = withFrom(`/archive/c/${c.id}/b/${b.id}`, from);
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

function LinkLine({ c, b, from }: { readonly c: Chan; readonly b: Block; readonly from: MaterialsProps["from"] }): ReactNode {
  const lp = linkParts(b);
  return (
    <a className="arm-lk" href={withFrom(`/archive/c/${c.id}/b/${b.id}`, from)}>
      <div className="arm-lk-t">
        <b>{lp.main}</b>
        <Unsent pending={!!b.pending} />
      </div>
      <span>{b.site || lp.host}</span>
    </a>
  );
}

interface Here {
  readonly w: Archive;
  readonly c: Chan | undefined;
  readonly items: readonly Block[];
  readonly uploads: boolean;
}

function useHere({ useArchive, useCity, sub, role }: MaterialsProps): Here {
  const read = useArchive((a) => a);
  const closed = useCity((c) => c.closed !== undefined);
  return useMemo(() => {
    const w = closed ? viewOnly(read) : read;
    const c = chanOf(w, sub);
    const items =
      c?.kind === "event"
        ? c.list
            .map((x) => (x.block !== undefined ? w.blocks.get(x.block) : undefined))
            .filter((b): b is Block => !!b && b.state === "open" && !b.private && b.may.see)
        : [];
    const ev = c?.ev;
    const uploads = !!c && !!ev?.enabled && ev.state !== "cancelled" && RECORDERS.has(role) && c.may.add && mayUpload(c, w.me);
    return { w, c, items, uploads };
  }, [read, closed, sub, role]);
}

function Adding({
  p,
  w,
  c,
  close,
}: {
  readonly p: MaterialsProps;
  readonly w: Archive;
  readonly c: Chan;
  readonly close: () => void;
}): ReactNode {
  const { usePref, useNames, setPref, add, card, preview, unpreview, tidy, firstPage, go, toast, t } = p;
  const pref = usePref((x) => x);
  const names = useNames((n) => n);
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
        return named([...new Set([w.me, ...(x && x.city !== "" ? w.residents : [])].filter((who) => who !== ""))], w.me, names);
      },
      sharerName: (s) => sharerName(s, names),
      preview,
      unpreview,
    }),
    [w, names, card, add, preview, unpreview],
  );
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
  return (
    <AddSheet
      locked
      api={addApi}
      dest={c.id}
      onClose={close}
      onAdded={(n) => {
        close();
        toast(t("已添加 {n} 件", { n }));
      }}
      onSee={(to) => {
        close();
        go(`/archive/c/${to}`);
      }}
      footer={(tray) => <TidyFooter api={tidyApi} {...tray} t={t} />}
      t={t}
    />
  );
}

function useAdding(p: MaterialsProps, here: Here): { readonly open: () => void; readonly sheet: ReactNode } {
  const [adding, setAdding] = useState(0);
  const { c } = here;
  const sheet = adding && c && here.uploads ? <Adding key={adding} p={p} w={here.w} c={c} close={() => setAdding(0)} /> : null;
  return { open: () => setAdding((n) => n + 1), sheet };
}

/** The day's capsule on the event's pages: 传资料 in place for its hosts and crew; for others, the way to what was shared. */
export function ArchiveStrip(p: MaterialsProps): ReactNode {
  const here = useHere(p);
  const adding = useAdding(p, here);
  const { phase, surface, from, t } = p;
  const { c, items, uploads } = here;
  const day = phase === "day" && (surface === "public" || surface === "live");
  const early = phase === "before" && surface === "prepare";
  if (!c || !(day || early)) return null;
  if (uploads)
    return (
      <>
        <button type="button" className="arc-pill" data-upload="" onClick={adding.open}>
          <PlusIcon />
          <span>{t("传资料")}</span>
          {items.length ? <span className="m">{t("{n} 件", { n: items.length })}</span> : null}
        </button>
        {adding.sheet}
      </>
    );
  if (!day || !items.length) return null;
  return (
    <a className="arc-pill" href={withFrom(`/archive/c/${c.id}`, from)}>
      <span>{t("资料")}</span>
      <span className="m">{t("{n} 件", { n: items.length })}</span>
    </a>
  );
}

/** For crew on the event's public page: 传资料 at the top, opening the add sheet in place. */
export function ArchiveBanner(p: MaterialsProps): ReactNode {
  const here = useHere(p);
  const adding = useAdding(p, here);
  const { phase, surface, role, t } = p;
  if (role !== "crew" || surface !== "public" || (phase !== "day" && phase !== "after") || !here.uploads) return null;
  return (
    <>
      <Button className="arc-up" data-upload="" onClick={adding.open}>
        <PlusIcon />
        <span>{t("传资料")}</span>
      </Button>
      {adding.sheet}
    </>
  );
}

/**
 * The wall of what was shared at the event, as each may see it, opening into 档案馆: on the day on its public page and
 * the hosts' 活动中 (uploads stay in the capsule above it), and after on its public page and recap, where its hosts
 * and crew add to it in place.
 */
export function ArchiveRecap(p: MaterialsProps): ReactNode {
  const here = useHere(p);
  const adding = useAdding(p, here);
  const { phase, surface, from, useFile, t } = p;
  const { c, items } = here;
  const day = phase === "day" && (surface === "public" || surface === "live");
  const after = phase === "after" && (surface === "public" || surface === "recap");
  const uploads = here.uploads && after;
  if (!(day || after) || !c || !items.length) return null;
  const shown = items.slice(0, 6);
  const thumbs = shown.filter((b) => b.kind !== "link");
  const links = shown.filter((b) => b.kind === "link");
  return (
    <section className="arm" aria-label={t("资料墙")}>
      <div className="arm-h">
        <h4 className="arc-sec">{t("资料墙")}</h4>
        <div className="arm-acts">
          {uploads ? (
            <button type="button" className="arm-add" data-upload="" onClick={adding.open}>
              <PlusIcon />
              <span>{t("传资料")}</span>
            </button>
          ) : null}
          <a className="arm-all" href={withFrom(`/archive/c/${c.id}`, from)}>
            {t("全部 {n}", { n: items.length })}
          </a>
        </div>
      </div>
      {thumbs.length ? (
        <div className="arm-g">
          {thumbs.map((b) => (
            <Thumb key={b.id} c={c} b={b} from={from} useFile={useFile} t={t} />
          ))}
        </div>
      ) : null}
      {links.length ? (
        <div className="arm-lks">
          {links.map((b) => (
            <LinkLine key={b.id} c={c} b={b} from={from} />
          ))}
        </div>
      ) : null}
      {adding.sheet}
    </section>
  );
}
