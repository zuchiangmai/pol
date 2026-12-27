import { isManuscript, resolveCityDid } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import type { EntryProps, MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import type { EventSlotOwner } from "@pol-market/events";
import { ArrowRight, BookOpen, ChevronRight, Folder, Upload } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { inferredEditionLang, readingEditions } from "../article-languages.ts";
import { eventBlocks, eventRecaps, materialKind } from "../event-materials.ts";
import type { Archive, ArchivePref, Block, Chan } from "../model.ts";
import { EDITION_WAIT_MS } from "../model.ts";
import { type AddApi, AddSheet } from "./add.tsx";
import type { GuestActions } from "./guest-actions.ts";
import { GuestInbox } from "./guest-inbox.tsx";
import { guestAddApi } from "./guest-sheet.tsx";
import { KindIcon, kindsName, nameOf, useArticlePreview } from "./home.tsx";
import { mdLabel, wall } from "./lib/ev.ts";
import { endonym } from "./lib/flip.ts";
import { blockCodesOf, blockHrefOf, chanHrefById, useEventMaterials } from "./lib/routes.ts";
import { viewOnly } from "./lib/shut.ts";
import { clock } from "./lib/tape.ts";
import { countsOf, kindOf } from "./lib/wall.ts";
import { Pic, PlusIcon } from "./parts.tsx";
import { docLabel } from "./sections.tsx";
import { named } from "./sharer.tsx";
import type { ArchiveFace, Names, T } from "./store.ts";
import { deckSlidesOf, deckTakesOf, readSlideFile } from "./take-pick.tsx";
import { tidyOptions } from "./tidy.tsx";
import "./archive.css";

export interface MaterialsFace {
  readonly guest?: GuestActions;
  readonly hooks: {
    readonly archive: Source<Archive>;
    readonly pref: Source<ArchivePref>;
    readonly names: Source<Names>;
  };
  readonly setPref: ArchiveFace["setPref"];
  readonly add: ArchiveFace["add"];
  readonly addDeck?: ArchiveFace["addDeck"];
  readonly createReplay?: ArchiveFace["createReplay"];
  readonly composeArticle?: ArchiveFace["composeArticle"];
  readonly card: ArchiveFace["card"];
  readonly preview: ArchiveFace["preview"];
  readonly unpreview: ArchiveFace["unpreview"];
  readonly firstPage: ArchiveFace["firstPage"];
  readonly fileUrl?: ArchiveFace["fileUrl"];
  readonly readBytes?: ArchiveFace["readBytes"];
  readonly loadTapes?: ArchiveFace["loadTapes"];
  readonly loadArticles?: ArchiveFace["loadArticles"];
  readonly transcribeTake?: ArchiveFace["transcribeTake"];
}

type UploadProps = MainProps<MaterialsFace, "archive">;
export type MaterialsProps = UploadProps & EventSlotOwner;

const chanOf = (w: Archive, sub: string): Chan | undefined =>
  w.chans.get(sub) ?? [...w.chans.values()].find((c) => c.kind === "event" && c.ref === sub);

interface Here {
  readonly w: Archive;
  readonly c: Chan | undefined;
  readonly items: readonly Block[];
  readonly waiting: number;
  readonly uploads: boolean;
}

function useHere({ useArchive, useCity, sub }: UploadProps): Here {
  const read = useArchive((a) => a);
  const closed = useCity((c) => c.closed !== undefined);
  return useMemo(() => {
    const w = closed ? viewOnly(read) : read;
    const c = chanOf(w, sub);
    return { w, c, ...eventBlocks(w, c) };
  }, [read, closed, sub]);
}

type Destination = { channel: Chan } | { title: string; guest?: GuestActions };

function Adding({
  p,
  w,
  target,
  close,
  notify,
}: {
  readonly p: UploadProps;
  readonly w: Archive;
  readonly target: Destination;
  readonly close: () => void;
  readonly notify: (message: string) => void;
}): ReactNode {
  const {
    usePref,
    useNames,
    setPref,
    add,
    addDeck,
    createReplay,
    composeArticle,
    card,
    preview,
    unpreview,
    firstPage,
    fileUrl,
    readBytes,
    loadTapes,
    transcribeTake,
    go,
    t,
  } = p;
  const pref = usePref((x) => x);
  const names = useNames((n) => n);
  const materials = useEventMaterials(w, p);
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
      ...(createReplay ? { createReplay } : {}),
      ...(composeArticle ? { composeArticle } : {}),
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
      preview,
      unpreview,
    }),
    [
      w,
      names,
      card,
      add,
      addDeck,
      createReplay,
      composeArticle,
      readBytes,
      firstPage,
      loadTapes,
      transcribeTake,
      fileUrl,
      preview,
      unpreview,
      t,
    ],
  );
  const resident = w.residents.includes(w.me);
  const channel = "channel" in target ? target.channel : undefined;
  const api: AddApi =
    "channel" in target
      ? addApi
      : target.guest
        ? guestAddApi({ event: p.sub, title: target.title, submit: target.guest.submit, preview, unpreview })
        : {
            ...addApi,
            checkingAccess: true,
            dests: () => [{ id: p.sub, kind: "event", title: target.title, files: true, open: true }],
            people: () => [],
            have: () => [],
            card: async () => null,
          };
  return (
    <AddSheet
      locked
      api={api}
      dest={channel?.id ?? p.sub}
      onClose={close}
      onAdded={(n) => {
        close();
        notify(
          channel && (resident || (channel.ev && (channel.ev.hosts ?? [channel.ev.host]).includes(w.me)))
            ? t("{n, plural, one {Added # item} other {Added # items}}", { n })
            : t("Sent {n}. They’ll be public once the host approves them.", {
                n,
              }),
        );
      }}
      onSee={(to, href) => {
        close();
        const x = w.chans.get(to);
        if (!href && x?.kind === "event") materials.open(x);
        else go(href ?? chanHrefById(w, to));
      }}
      {...(channel ? { tidy: tidyOptions(w, pref, setPref) } : {})}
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

function UploadButton({
  p,
  w,
  c,
  agent,
  from,
  guest,
}: {
  readonly p: UploadProps;
  readonly w: Archive;
  readonly c: Chan;
  readonly agent?: boolean;
  readonly from?: string;
  readonly guest?: GuestActions;
}): ReactNode {
  const [adding, setAdding] = useState(!!from);
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const { t } = p;
  const close = () => {
    setAdding(false);
    if (from) p.go(from, { replace: true });
  };
  return (
    <>
      <button
        type="button"
        className={agent ? "arc-mat-up arc-agent-upload" : "arc-mat-up"}
        data-upload=""
        onClick={() => {
          setNotice(undefined);
          setAdding(true);
        }}
      >
        {agent ? <Upload aria-hidden="true" /> : <PlusIcon />}
        <span>{agent ? t("Upload Materials") : t("Upload")}</span>
      </button>
      {notice && (
        <span className="arc-agent-added" role="status">
          {notice}
        </span>
      )}
      {adding && (
        <Adding
          p={p}
          w={w}
          target={guest ? { title: c.title, guest } : { channel: c }}
          close={close}
          notify={agent ? setNotice : p.toast}
        />
      )}
    </>
  );
}

function materialLabel(k: string, t: T) {
  return k === "deck" ? t("Replays") : kindsName(k, t);
}

function materialDetails(b: Block, w: Archive, t: T) {
  if (b.kind === "audio") {
    const tape = b.take ? w.tapes.get(b.take) : undefined;
    const duration = tape?.dur || b.dur;
    const last = tape?.segs.at(-1);
    return [duration ? clock(duration) : "", last ? t("Last caption at {time}", { time: clock(last.t + last.d) }) : ""]
      .filter(Boolean)
      .join(" · ");
  }
  const pages = b.pages ? t("{n, plural, one {# page} other {# pages}}", { n: b.pages }) : "";
  return [docLabel(b), pages].filter(Boolean).join(" · ");
}

function MaterialTitle({ b, city, t, load }: { b: Block; city: string | undefined; t: T; load: MaterialsFace["loadArticles"] }) {
  const preview = useArticlePreview(b, city, load, false);
  return nameOf(b, undefined, t, preview);
}

function OrganizedMaterials({ p, w, items }: { p: UploadProps; w: Archive; items: readonly Block[] }) {
  const { t, go, loadArticles } = p;
  const groups = new Map<Block["kind"], Block[]>();
  for (const b of items) {
    const k = materialKind(b);
    const group = groups.get(k);
    if (group) group.push(b);
    else groups.set(k, [b]);
  }
  const order: Block["kind"][] = [
    "audio",
    "deck",
    "recap",
    "article",
    "image",
    "video",
    "file",
    "link",
    "report",
    "transcript",
    "questions",
    "text",
    "post",
  ];
  return (
    <div className="arc-agent-organized">
      {!items.length ? <span role="status">{w.syncing ? t("Loading…") : t("No materials yet")}</span> : null}
      {order.map((kind) => {
        const group = groups.get(kind);
        if (!group) return null;
        return (
          <div className="arc-agent-category" key={kind}>
            <strong>
              <KindIcon k={kind} className={`arc-agent-kind arc-kind-${kind}`} />
              {materialLabel(kind, t)} · {fmt.number(group.length)}
            </strong>
            {group.map((b) => {
              const detail = materialDetails(b, w, t);
              return (
                <button key={b.id} type="button" onClick={() => go(blockHrefOf(w, b.id))}>
                  <span>
                    <bdi>
                      {b.kind === "recap" || b.kind === "article" ? (
                        <MaterialTitle b={b} city={w.here?.id} t={t} load={loadArticles} />
                      ) : (
                        b.title || b.files?.[0]?.name || b.body.slice(0, 80) || b.site || materialLabel(kind, t)
                      )}
                    </bdi>
                    {detail && <small>{detail}</small>}
                  </span>
                  <ChevronRight aria-hidden="true" />
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

export function ArchiveEventUpload(p: EntryProps<"demos.materials", MaterialsFace, never, "archive">): ReactNode {
  const { w, c, items, uploads } = useHere(p);
  const materials = useEventMaterials(w, p);
  if (c?.kind !== "event" || c.ref !== p.sub || !c.ev || c.ev.state === "cancelled") return null;
  if (p.view === "organized") return <OrganizedMaterials p={p} w={w} items={items} />;
  if (p.view === "summary") {
    const { t } = p;
    const kinds = [...new Set(items.map(materialKind))];
    return (
      <button type="button" className="arc-agent-summary" data-empty={items.length === 0 || undefined} onClick={() => materials.open(c)}>
        {kinds.length > 0 && (
          <span className="arc-agent-kinds" aria-hidden="true">
            {kinds.slice(0, 3).map((k) => (
              <KindIcon k={k} key={k} className={`arc-agent-kind arc-kind-${k}`} />
            ))}
          </span>
        )}
        <strong>
          {items.length
            ? t("{n, plural, one {# material} other {# materials}}", { n: items.length })
            : w.syncing
              ? t("Loading…")
              : t("No materials yet")}
        </strong>
        {items.length > 0 && <span>{kinds.map((k) => materialLabel(k, t)).join(" · ")}</span>}
        <ChevronRight aria-hidden="true" />
      </button>
    );
  }
  return uploads ? <UploadButton key={`${w.me}:${c.id}`} p={p} w={w} c={c} agent /> : null;
}

function Entry({
  p,
  here,
  wide,
  summaryOnly = false,
}: {
  readonly p: MaterialsProps;
  readonly here: Here;
  readonly wide: boolean;
  readonly summaryOnly?: boolean;
}): ReactNode {
  const { useFile, t } = p;
  const { w, c, items, waiting, uploads } = here;
  const materials = useEventMaterials(w, p);
  const direct = !summaryOnly && p.surface === "public" && p.upload;
  if (direct && (!w.read || (!c && w.syncing))) return <SectionSkeleton variant="rows" label={t("Loading…")} />;
  const inbox =
    p.guestUpload && w.read && !w.closed && c?.kind === "event" && c.ref === p.sub && c.ev?.review === "ok" && c.ev.state !== "cancelled"
      ? p.guest
      : undefined;
  const guest = p.surface === "public" && !uploads ? inbox : undefined;
  if (direct && !uploads && !guest)
    return (
      <a href={p.from} data-replace="">
        {t("Uploads aren’t available for this event.")}
      </a>
    );
  if (!c || (!items.length && !waiting && !uploads && !inbox)) return null;
  const review = inbox && w.me && c.ev && ((c.ev.hosts ?? [c.ev.host]).includes(w.me) || w.cities.get(c.city)?.coordinators.has(w.me));
  const kinds = kindsLine(items, t);
  const publicWorks = !summaryOnly && p.surface === "public" && p.phase === "after" && items.some((b) => b.kind === "recap");
  const label = publicWorks ? t("All Materials") : t("Material");
  return (
    <>
      {(!summaryOnly || items.length > 0 || waiting > 0) && (
        <div
          className={wide ? "arc-mat wide" : publicWorks ? "arc-mat arc-mat-published" : "arc-mat"}
          data-summary={summaryOnly || undefined}
        >
          {items.length || waiting ? (
            <a className="arc-mat-see" {...materials.link(c)} title={kinds}>
              {publicWorks || summaryOnly ? <Folder aria-hidden="true" /> : <Peek items={items} useFile={useFile} />}
              <span className="arc-mat-t">
                <span className="arc-mat-n">
                  {summaryOnly ? <span className="arc-mat-label">{label}</span> : label}
                  <span className="m">{publicWorks ? kinds : t("{n, plural, one {# item} other {# items}}", { n: items.length })}</span>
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
          {!summaryOnly && (uploads || guest) ? (
            <UploadButton
              key={`${w.me}:${c.id}:${!!direct}:${uploads}`}
              p={p}
              w={w}
              c={c}
              {...(direct ? { from: p.from } : {})}
              {...(guest ? { guest } : {})}
            />
          ) : null}
        </div>
      )}
      {inbox && review ? (
        <GuestInbox compact={summaryOnly} key={`${w.me}:${c.id}`} api={inbox} event={c.ref} title={c.title} firstPage={p.firstPage} t={t} />
      ) : null}
    </>
  );
}

const onStrip = ({ phase, surface }: MaterialsProps): boolean =>
  (phase === "before" && (surface === "prepare" || surface === "public" || surface === "drawer")) ||
  (phase === "day" && (surface === "public" || surface === "live" || surface === "drawer")) ||
  (phase === "after" && (surface === "public" || surface === "drawer"));

function PublicIntake({ p, target, close, w }: { p: MaterialsProps; target: Destination | null; close: () => void; w: Archive }) {
  const actor = !target ? undefined : "channel" in target ? w.me : target.guest ? "" : undefined;
  const [openedAs, setOpenedAs] = useState(actor);
  useEffect(() => {
    if (openedAs === undefined && actor != null) setOpenedAs(actor);
  }, [actor, openedAs]);
  if (!target || (actor != null && openedAs != null && actor !== openedAs)) {
    return (
      <Sheet
        open
        title={p.t("Add Items")}
        closeLabel={p.t("Close")}
        onOpenChange={(on) => {
          if (!on) close();
        }}
      >
        <p role="alert">{p.t("Uploads aren’t available for this event.")}</p>
      </Sheet>
    );
  }
  return <Adding p={p} w={w} target={target} close={close} notify={p.toast} />;
}

function PublicMaterials({ p, here, title }: { p: MaterialsProps; here: Here; title: string }) {
  const [dismissed, setDismissed] = useState(0);
  const request = p.uploadRequest ?? 0;
  const close = () => {
    setDismissed(request);
    if (p.upload) p.go(p.from, { replace: true });
  };
  const { w, c, uploads } = here;
  const me = p.useMe((m) => m);
  const sameCity = !w.here || w.here.id === p.event.city;
  const sameActor = !me.loading && (me.did ?? "") === resolveCityDid(w, w.me);
  const approved =
    c?.kind === "event" &&
    c.ref === p.sub &&
    c.ev?.ref === p.sub &&
    c.ev.polis === p.event.city &&
    c.ev.review === "ok" &&
    c.ev.state !== "cancelled";
  const available = !w.closed && sameCity && p.sub === p.event.event && (!c || approved);
  let target: Destination | null = null;
  if (available) {
    if (!sameActor || (me.did && (!w.read || !c || (!uploads && w.syncing)))) target = { title };
    else if (me.did && c && uploads) target = { channel: c };
    else if (p.guest) target = { title, guest: p.guest };
  }
  return (
    <>
      {(p.upload || request > dismissed) && <PublicIntake p={p} w={w} target={target} close={close} />}
      {available && w.read && sameActor && approved && <Entry p={p} here={here} wide={false} summaryOnly />}
    </>
  );
}

export function ArchiveStrip(p: MaterialsProps): ReactNode {
  const here = useHere(p);
  if (!onStrip(p)) return null;
  if (p.surface === "public" && p.guestUpload && p.uploadTitle !== undefined) {
    return <PublicMaterials key={p.sub} p={p} here={here} title={p.uploadTitle} />;
  }
  return <Entry p={p} here={here} wide={false} />;
}

export function ArchiveRecap(p: MaterialsProps): ReactNode {
  const here = useHere(p);
  if (p.phase !== "after") return null;
  if (p.surface === "recap") return <Entry p={p} here={here} wide />;
  return p.surface === "public" && here.c && here.c.ev?.state !== "cancelled" ? (
    <PublishedRecaps p={p} w={here.w} c={here.c} items={here.items} />
  ) : null;
}

function PublishedRecaps({ p, w, c, items }: { p: MaterialsProps; w: Archive; c: Chan; items: readonly Block[] }) {
  const works = useMemo(() => eventRecaps(items, c.id, c.ev?.speakerOrder), [items, c]);
  if (!works.length) return null;
  const codes = blockCodesOf(w);
  return (
    <div className="arc-event-recaps">
      {works.map(({ block, published }) => (
        <RecapCard
          key={block.id}
          block={block}
          city={w.here?.id}
          t={p.t}
          date={mdLabel(wall(published, c.ev?.tz))}
          href={blockHrefOf(w, block.id, undefined, undefined, codes)}
          load={p.loadArticles}
        />
      ))}
    </div>
  );
}

function RecapCard({
  block,
  city,
  t,
  date,
  href,
  load,
}: {
  readonly block: Block;
  readonly city: string | undefined;
  readonly t: T;
  readonly date: string;
  readonly href: string;
  readonly load: MaterialsFace["loadArticles"];
}) {
  const ui = lang();
  const [picked, pick] = useState<string>();
  const [attempted, finish] = useState<string>();
  const options = [...readingEditions(block, city)].flatMap(([language, key]) => {
    const cached = block.articles?.get(key);
    const meta = block.articleCredits?.get(key);
    const art = cached && isManuscript(cached) ? cached : undefined;
    const file = meta?.candidateFiles?.join(",") ?? meta?.file ?? key;
    if (cached && !art && !meta?.candidateFiles?.some((cid) => cid !== meta.file)) return [];
    return [{ key, file, art, meta: cached ? undefined : meta, effective: language || inferredEditionLang(block, key, art) }];
  });
  const choice = options.find((o) => o.key === picked) ?? options[0];
  const key = choice?.key;
  const file = choice?.file;
  const art = choice?.art;
  const failed = !art && file !== undefined && attempted === file;
  useEffect(() => {
    if (!load || art || failed || key === undefined || file === undefined) return;
    let active = true;
    const done = () => {
      if (active) finish(file);
    };
    const timeout = setTimeout(done, EDITION_WAIT_MS);
    void load([block.id], key).then(done, done);
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [block.id, key, file, art, failed, load]);
  if (!choice) return null;
  const title = art ? art.title?.trim() || nameOf(block, undefined, t) : choice.meta?.title?.trim();
  if (!title && options.length === 1 && !choice.meta?.file) return null;
  const lead = (art ? art.lead : choice.meta?.about)?.trim();
  const language = choice.effective || undefined;
  const text = title && (
    <>
      <h3 lang={language} dir="auto">
        {title}
      </h3>
      {lead && lead !== title && (
        <p lang={language} dir="auto">
          {lead}
        </p>
      )}
    </>
  );
  return (
    <article className="arc-event-recap" aria-busy={!art && !failed}>
      <header>
        <strong>
          <BookOpen aria-hidden="true" />
          {t("Recap")}
        </strong>
        <span className="arc-recap-meta">
          {t("Published {date}", { date })}
          {options.length > 1 ? (
            <select value={choice.key} aria-label={t("Recap Language")} onChange={(e) => pick(e.currentTarget.value)}>
              {options.map((o) => (
                <option key={o.key} value={o.key} lang={o.effective || undefined}>
                  {o.effective ? endonym(o.effective) : t("Original")}
                </option>
              ))}
            </select>
          ) : language ? (
            ` · ${fmt.language(language, ui)}`
          ) : null}
        </span>
      </header>
      {art ? (
        <a href={`${href}?article=${encodeURIComponent(choice.key)}`} aria-label={`${t("Read Recap")} · ${title}`}>
          {text}
          <span>
            {t("Read Recap")}
            <ArrowRight aria-hidden="true" />
          </span>
        </a>
      ) : (
        <div className="arc-recap-preview">
          {text}
          <span role="status">{failed ? t("Couldn’t load this edition.") : t("Loading…")}</span>
          {failed && (
            <button className="ar-dk-pill" type="button" onClick={() => finish(undefined)}>
              {t("Try Again")}
            </button>
          )}
        </div>
      )}
    </article>
  );
}
