import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import type { EventSlotOwner } from "@pol-market/events";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import type { Archive, ArchivePref, Block, Chan } from "../model.ts";
import { type AddApi, AddSheet } from "./add.tsx";
import { cityFor } from "./ai.ts";
import { named, sharerName } from "./block.tsx";
import { KindIcon, kindsName } from "./home.tsx";
import { chanHrefById, eventMatsHref } from "./lib/routes.ts";
import { viewOnly } from "./lib/shut.ts";
import { countsOf, kindOf } from "./lib/wall.ts";
import { Pic, PlusIcon } from "./parts.tsx";
import type { ArchiveFace, Names, T } from "./store.ts";
import { deckSlidesOf, deckTakesOf, readSlideFile } from "./take-pick.tsx";
import { type TidyApi, TidyFooter } from "./tidy.tsx";
import "./archive.css";

export interface MaterialsFace {
  readonly hooks: {
    readonly archive: Source<Archive>;
    readonly pref: Source<ArchivePref>;
    readonly names: Source<Names>;
  };
  readonly setPref: ArchiveFace["setPref"];
  readonly add: ArchiveFace["add"];
  readonly addDeck?: ArchiveFace["addDeck"];
  readonly card: ArchiveFace["card"];
  readonly preview: ArchiveFace["preview"];
  readonly unpreview: ArchiveFace["unpreview"];
  readonly tidy: ArchiveFace["tidy"];
  readonly firstPage: ArchiveFace["firstPage"];
  readonly fileUrl?: ArchiveFace["fileUrl"];
  readonly readBytes?: ArchiveFace["readBytes"];
  readonly loadTapes?: ArchiveFace["loadTapes"];
  readonly transcribeTake?: ArchiveFace["transcribeTake"];
}

export type MaterialsProps = MainProps<MaterialsFace, "archive"> & EventSlotOwner;

const chanOf = (w: Archive, sub: string): Chan | undefined =>
  w.chans.get(sub) ?? [...w.chans.values()].find((c) => c.kind === "event" && c.ref === sub);

interface Here {
  readonly w: Archive;
  readonly c: Chan | undefined;
  readonly items: readonly Block[];
  readonly waiting: number;
  readonly uploads: boolean;
}

function useHere({ useArchive, useCity, sub }: MaterialsProps): Here {
  const read = useArchive((a) => a);
  const closed = useCity((c) => c.closed !== undefined);
  return useMemo(() => {
    const w = closed ? viewOnly(read) : read;
    const c = chanOf(w, sub);
    const all =
      c?.kind === "event"
        ? c.list.map((x) => (x.block !== undefined ? w.blocks.get(x.block) : undefined)).filter((b): b is Block => !!b && b.may.see)
        : [];
    const items = all.filter((b) => b.state === "open" && !b.private && !b.waiting);
    const waiting = all.filter((b) => b.waiting && b.by !== w.me && b.may.open).length;
    const uploads = !!c && c.ev?.state !== "cancelled" && c.may.add;
    return { w, c, items, waiting, uploads };
  }, [read, closed, sub]);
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
  const {
    usePref,
    useNames,
    setPref,
    add,
    addDeck,
    card,
    preview,
    unpreview,
    tidy,
    firstPage,
    fileUrl,
    readBytes,
    loadTapes,
    transcribeTake,
    go,
    toast,
    t,
  } = p;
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
      ...(addDeck ? { addDeck } : {}),
      takes: (chanId) => deckTakesOf(w, chanId, t),
      slides: (chanId) => deckSlidesOf(w, chanId),
      readSlide: (sl) => readSlideFile(sl, readBytes),
      firstPage,
      ...(loadTapes ? { loadTapes: () => loadTapes() } : {}),
      ...(transcribeTake ? { transcribeTake } : {}),
      ...(fileUrl ? { fileUrl } : {}),
      me: w.me,
      people: (chanId) => {
        const x = w.chans.get(chanId);
        return named([...new Set([w.me, ...(x && x.city !== "" ? w.residents : [])].filter((who) => who !== ""))], w.me, names);
      },
      sharerName: (s) => sharerName(s, names),
      preview,
      unpreview,
    }),
    [w, names, card, add, addDeck, readBytes, firstPage, loadTapes, transcribeTake, fileUrl, preview, unpreview, t],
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
  const resident = w.residents.includes(w.me);
  return (
    <AddSheet
      locked
      api={addApi}
      dest={c.id}
      onClose={close}
      onAdded={(n) => {
        close();
        toast(
          resident || (c.ev ? (c.ev.hosts ?? [c.ev.host]).includes(w.me) : false)
            ? t("{n, plural, one {Added # item} other {Added # items}}", { n })
            : t("Sent {n}. They’ll be public once the host approves them.", {
                n,
              }),
        );
      }}
      onSee={(to) => {
        close();
        const x = w.chans.get(to);
        go(x?.kind === "event" ? eventMatsHref(w, x) : chanHrefById(w, to));
      }}
      footer={(tray) => <TidyFooter api={tidyApi} {...tray} t={t} />}
      t={t}
    />
  );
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
  const [adding, setAdding] = useState(0);
  const { useFile, t } = p;
  const { w, c, items, waiting, uploads } = here;
  if (!c || (!items.length && !waiting && !uploads)) return null;
  const kinds = kindsLine(items, t);
  return (
    <div className={wide ? "arc-mat wide" : "arc-mat"}>
      {items.length || waiting ? (
        <a className="arc-mat-see" href={eventMatsHref(w, c)} title={kinds}>
          <Peek items={items} useFile={useFile} />
          <span className="arc-mat-t">
            <span className="arc-mat-n">
              {t("Material")}
              <span className="m">
                {t("{n, plural, one {# item} other {# items}}", {
                  n: items.length,
                })}
              </span>
              {waiting ? <span className="m">{t("{n} awaiting approval", { n: waiting })}</span> : null}
            </span>
            {wide && kinds ? <span className="arc-mat-k">{kinds}</span> : null}
          </span>
          {wide ? <span className="arc-mat-go">{t("Open in Archive")}</span> : null}
          <ChevronRight className="arc-mat-chev" aria-hidden />
        </a>
      ) : wide ? (
        <span className="arc-mat-none">{t("Nothing shared yet")}</span>
      ) : null}
      {uploads ? (
        <button type="button" className="arc-mat-up" data-upload="" onClick={() => setAdding((n) => n + 1)}>
          <PlusIcon />
          <span>{t("Upload")}</span>
        </button>
      ) : null}
      {adding && uploads ? <Adding key={adding} p={p} w={w} c={c} close={() => setAdding(0)} /> : null}
    </div>
  );
}

const onStrip = ({ phase, surface }: MaterialsProps): boolean =>
  (phase === "before" && (surface === "prepare" || surface === "public" || surface === "drawer")) ||
  (phase === "day" && (surface === "public" || surface === "live" || surface === "drawer")) ||
  (phase === "after" && (surface === "public" || surface === "drawer"));

export function ArchiveStrip(p: MaterialsProps): ReactNode {
  const here = useHere(p);
  if (!onStrip(p)) return null;
  return <Entry p={p} here={here} wide={false} />;
}

export function ArchiveRecap(p: MaterialsProps): ReactNode {
  const here = useHere(p);
  if (p.phase !== "after" || p.surface !== "recap") return null;
  return <Entry p={p} here={here} wide />;
}
