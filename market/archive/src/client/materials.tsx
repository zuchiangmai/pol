import { withFrom } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import type { EventRole, EventSlotOwner } from "@pol-market/events";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { mayUpload } from "../fold.ts";
import type { Archive, ArchivePref, Block, Chan } from "../model.ts";
import { type AddApi, AddSheet } from "./add.tsx";
import { cityFor } from "./ai.ts";
import { named, sharerName } from "./block.tsx";
import type { ArchiveFace, Names, T } from "./face.ts";
import { KindIcon, kindsName } from "./home.tsx";
import { viewOnly } from "./lib/shut.ts";
import { countsOf, kindOf } from "./lib/wall.ts";
import { Pic, PlusIcon } from "./parts.tsx";
import { type TidyApi, TidyFooter } from "./tidy.tsx";
import "./archive.css";
import { chanHref, chanHrefById } from "./lib/routes.ts";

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
        go(chanHrefById(w, to));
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

function Peek({ items, useFile }: { readonly items: readonly Block[]; readonly useFile: MaterialsProps["useFile"] }): ReactNode {
  const tiles = [...items.filter((b) => b.pic !== ""), ...items.filter((b) => b.pic === "")].slice(0, 3);
  return (
    <span className="arc-peek" aria-hidden="true">
      {tiles.map((b) => {
        const icon = <KindIcon k={b.kind} className="arc-peek-ic" />;
        return (
          <span key={b.id} className="arc-peek-t">
            {b.pic ? <Pic useFile={useFile} b={b} alt="" loading="lazy" fallback={icon} /> : icon}
          </span>
        );
      })}
    </span>
  );
}

const kindsLine = (items: readonly Block[], t: T): string =>
  countsOf(items.map((b) => ({ b, role: "plain", kind: kindOf(b), wide: false })))
    .map((x) => `${kindsName(x.kind, t)} ${fmt.number(x.n)}`)
    .join(" · ");

function Entry({ p, here, wide }: { readonly p: MaterialsProps; readonly here: Here; readonly wide: boolean }): ReactNode {
  const adding = useAdding(p, here);
  const { from, useFile, t } = p;
  const { c, items, uploads } = here;
  if (!c || (!items.length && !uploads)) return null;
  const kinds = kindsLine(items, t);
  return (
    <div className={wide ? "arc-mat wide" : "arc-mat"}>
      {items.length ? (
        <a className="arc-mat-see" href={withFrom(`/${chanHref(here.w, c).replace(/^\//, "")}`, from)} title={kinds}>
          <Peek items={items} useFile={useFile} />
          <span className="arc-mat-t">
            <span className="arc-mat-n">
              {t("资料")}
              <span className="m">{t("{n} 件", { n: items.length })}</span>
            </span>
            {wide ? <span className="arc-mat-k">{kinds}</span> : null}
          </span>
          {wide ? <span className="arc-mat-go">{t("在档案馆查看")}</span> : null}
          <ChevronRight className="arc-mat-chev" aria-hidden />
        </a>
      ) : wide ? (
        <span className="arc-mat-none">{t("还没有资料")}</span>
      ) : null}
      {uploads ? (
        <button type="button" className="arc-mat-up" data-upload="" onClick={adding.open}>
          <PlusIcon />
          <span>{t("传资料")}</span>
        </button>
      ) : null}
      {adding.sheet}
    </div>
  );
}

const onStrip = ({ phase, surface }: MaterialsProps): boolean =>
  (phase === "before" && surface === "prepare") ||
  (phase === "day" && (surface === "public" || surface === "live")) ||
  (phase === "after" && surface === "public");

/**
 * The event's way into what was shared there, in its strip: before it on the hosts' 准备, on the day on its public page
 * and the hosts' 活动中, after on its public page. One capsule opens the event's channel in 档案馆, where materials are laid out by
 * kind; its hosts and crew add to it in place with 传资料 beside it. Nothing for those who may not upload until
 * something is shared.
 */
export function ArchiveStrip(p: MaterialsProps): ReactNode {
  const here = useHere(p);
  if (!onStrip(p) || (p.phase === "before" && !here.uploads)) return null;
  return <Entry p={p} here={here} wide={false} />;
}

/** After the event, on the hosts' 复盘 that has no strip: the same way in, with how many of each kind. */
export function ArchiveRecap(p: MaterialsProps): ReactNode {
  const here = useHere(p);
  if (p.phase !== "after" || p.surface !== "recap") return null;
  return <Entry p={p} here={here} wide />;
}
