import { type InternalRoute, withFrom } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Menu } from "@pol/ui-kit/menu";
import { PageBar } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { episodeLength } from "../edit.ts";
import type { EpisodeDraft, PodcastSnapshot } from "../model.ts";
import { Editor } from "./editor.tsx";
import { RoomBookingSheet } from "./room-sheet.tsx";
import { ShowSheet } from "./sheets.tsx";
import { type PodcastProps, stamp, type T } from "./types.ts";
import "@pol/ui-kit/kiln.css";
import "./podcast.css";

export const PODCAST_PICTURE = { app: { icon: "p-salpinx", color: "clay" } } as const;

export function PodcastPage(props: PodcastProps): ReactNode {
  const { useStudio, useApps, renderFactorySlot, go, sub, t, backTo } = props;
  const snap = useStudio((s) => s);
  const title = useApps((apps) => apps.find((a) => a.name === "podcast")?.title ?? t("Podcasts"));
  const from = backTo("/");
  if (sub.startsWith("from-event/")) return <FromEvent {...props} event={sub.slice("from-event/".length)} from={from} />;
  const parts = (sub || "").split("/");
  if (parts[0] === "e" && parts[1]) {
    const draft = snap.drafts.find((d) => d.id === parts[1]);
    const binnedDraft = draft ? undefined : snap.binned.find((d) => d.id === parts[1]);
    const found = draft ?? binnedDraft;
    if (found) return <Editor {...props} draft={found} isBinned={Boolean(binnedDraft)} snap={snap} />;
    const epBack = from === "/" ? "/podcast" : from;
    const plainEp = (
      <PageBar title={title} picture={null} back={{ label: t("Back to Episodes"), go: () => (props.up ? props.up(epBack) : go(epBack)) }} />
    );
    return (
      <div className="frame pc-page">
        {renderFactorySlot(
          "city.bar",
          { title, picture: PODCAST_PICTURE, goBack: epBack, backLabel: t("Back to Episodes") },
          { fallback: plainEp },
        )}
        {renderFactorySlot("city.line", {})}
        {!snap.loaded ? (
          <main className="pc-bin">
            <SectionSkeleton variant="reader" label={t("Opening…")} />
          </main>
        ) : (
          <EmptyState
            title={t("No episodes yet")}
            action={
              <Button variant="primary" onClick={() => (props.up ? props.up(epBack) : go(epBack))}>
                {t("Back to Episodes")}
              </Button>
            }
          />
        )}
      </div>
    );
  }
  const inBin = parts[0] === "bin";
  const goBack = (): void => (from === "/" || !props.up ? go(from) : props.up(from));
  const plain = (
    <PageBar
      title={inBin ? t("Trash") : title}
      picture={null}
      back={
        inBin
          ? { label: t("Back to Episodes"), go: () => (props.up ? props.up("/podcast") : go("/podcast")) }
          : { label: from === "/" ? t("Home") : t("Back"), go: goBack }
      }
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    {
      title,
      ...(inBin ? { subTitle: t("Trash"), goBack: "/podcast", backLabel: t("Back to Episodes") } : from === "/" ? {} : { goBack: from }),
      picture: PODCAST_PICTURE,
    },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});
  return (
    <div className="frame pc-page">
      {bar}
      {line}
      {inBin ? <Bin {...props} snap={snap} /> : <Home {...props} snap={snap} />}
    </div>
  );
}

function FromEvent(props: PodcastProps & { readonly event: string; readonly from: InternalRoute }): ReactNode {
  const { event, from, createEventDraft, useApps, renderFactorySlot, go, toast, t } = props;
  const title = useApps((apps) => apps.find((a) => a.name === "podcast")?.title ?? t("Podcasts"));
  const started = useRef("");
  useEffect(() => {
    if (started.current === event) return;
    started.current = event;
    const keep = (to: InternalRoute): InternalRoute => (from === "/" ? to : withFrom(to, from));
    createEventDraft(event).then(
      (id) => go(keep(`/podcast/e/${id}`)),
      (err: unknown) => {
        toast(err instanceof Error ? err.message : String(err), true);
        go(keep("/podcast"));
      },
    );
  }, [event, from, createEventDraft, go, toast]);
  const plain = (
    <PageBar
      title={title}
      picture={null}
      back={{ label: from === "/" ? t("Home") : t("Back"), go: () => (props.up ? props.up(from) : go(from)) }}
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    { title, picture: PODCAST_PICTURE, ...(from === "/" ? {} : { goBack: from }) },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});
  return (
    <div className="frame pc-page">
      {bar}
      {line}
      <main className="pc-bin">
        <SectionSkeleton variant="rows" rows={3} label={t("Opening…")} />
      </main>
    </div>
  );
}

function statusOf(d: EpisodeDraft, t: T): { text: string; tone: "" | "ok" } {
  if (d.lastExport && d.lastExport.from >= d.editedAt) return { text: t("Exported"), tone: "ok" };
  if (d.lastExport) return { text: t("Edited since export"), tone: "" };
  if (d.clips.length === 0) return { text: t("No sound yet"), tone: "" };
  return { text: t("Draft"), tone: "" };
}

export function draftTitle(d: EpisodeDraft, t: T): string {
  return d.title.trim() || t("Untitled episode");
}

function Home(props: PodcastProps & { readonly snap: PodcastSnapshot }): ReactNode {
  const { snap, t, go, createDraft, bin, toast, useStore, actions, bookRoom, useCity } = props;
  const showOpen = useStore((s) => s.showOpen);
  const roomOpen = useStore((s) => s.roomOpen);
  const closed = useCity((c) => c.closed !== undefined);
  const room = snap.room;
  const pendingRooms = room?.mine.filter((b) => b.hold.standing === "wait").length ?? 0;
  const showRoomEntry = Boolean(bookRoom) && (!closed || (room?.mine.length ?? 0) > 0 || (room?.spaces.length ?? 0) > 0);
  const show = snap.show;
  const open = async (): Promise<void> => {
    try {
      const id = await createDraft();
      go(`/podcast/e/${id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  };
  return (
    <main className="pc-home">
      <aside className="pc-show">
        <span className="pc-cover pc-cover-lg" aria-hidden="true">
          {(show?.title || t("Podcasts")).slice(0, 1)}
        </span>
        <div>
          <h2 className="pc-show-title">{show?.title || t("My Podcast")}</h2>
          {show?.about && show.about !== show.title ? <p className="pc-muted">{show.about}</p> : null}
          {show?.author ? <p className="pc-muted pc-small">{show.author}</p> : null}
        </div>
        <Button onClick={() => actions.setShowOpen(true)}>{t("Show Details")}</Button>
        <span className="pc-grow" />
        <a className="pc-quiet-link" href="/podcast/bin">
          {t("Trash")}
          {snap.binned.length > 0 ? ` · ${snap.binned.length}` : ""}
        </a>
      </aside>
      <section className="pc-list-wrap" aria-label={t("Episodes")}>
        <div className="pc-list-head">
          <h2>{t("Episodes")}</h2>
          <div className="pc-actions">
            {showRoomEntry ? (
              <Button onClick={() => actions.setRoomOpen(true)}>
                {t("Book Podcast Room")}
                {pendingRooms > 0 ? <span className="pc-badge">{pendingRooms}</span> : null}
              </Button>
            ) : null}
            <Button variant="primary" onClick={() => void open()}>
              {t("New Episode")}
            </Button>
          </div>
        </div>
        {!snap.loaded ? (
          <SectionSkeleton variant="rows" rows={4} label={t("Opening…")} />
        ) : snap.drafts.length === 0 ? (
          <EmptyState
            title={t("No episodes yet")}
            description={t("Create an episode, record or import audio, edit it, then export it.")}
            action={
              <Button variant="primary" onClick={() => void open()}>
                {t("New Episode")}
              </Button>
            }
          />
        ) : (
          <ul className="pc-list">
            {snap.drafts.map((d) => {
              const st = statusOf(d, t);
              return (
                <li key={d.id} className="pc-row">
                  <a className="pc-row-main" href={`/podcast/e/${d.id}`}>
                    <span className="pc-row-title">{draftTitle(d, t)}</span>
                    <span className="pc-row-sub">{d.episodeNumber > 0 ? t("Episode {n}", { n: d.episodeNumber }) : t("No number")}</span>
                  </a>
                  <span className={`pc-chip${st.tone ? ` ${st.tone}` : ""}`}>{st.text}</span>
                  <span className="pc-mono pc-row-len">{stamp(episodeLength(d.clips))}</span>
                  <span className="pc-row-when pc-muted">{fmt.dateTime(d.updatedAt)}</span>
                  <Menu
                    trigger={
                      <button type="button" className="pc-icon" aria-label={t("More")}>
                        ···
                      </button>
                    }
                    items={[{ label: t("Move to Trash"), danger: true, onSelect: () => void bin(d.id) }]}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <ShowSheet {...props} open={showOpen} onOpenChange={actions.setShowOpen} />
      {showRoomEntry && roomOpen ? <RoomBookingSheet {...props} snap={snap} open onOpenChange={actions.setRoomOpen} /> : null}
    </main>
  );
}

function Bin(props: PodcastProps & { readonly snap: PodcastSnapshot }): ReactNode {
  const { snap, t, unbin, deleteDraft } = props;
  const [gone, setGone] = useState<EpisodeDraft | null>(null);
  return (
    <main className="pc-bin">
      <p className="pc-muted">
        {t("Episodes in Trash are only on this device. Once you delete them permanently, they can’t be restored.")}
      </p>
      {!snap.loaded ? (
        <SectionSkeleton variant="rows" rows={3} label={t("Opening…")} />
      ) : snap.binned.length === 0 ? (
        <EmptyState title={t("Trash is empty")} />
      ) : (
        <ul className="pc-list">
          {snap.binned.map((d) => (
            <li key={d.id} className="pc-row">
              <span className="pc-row-main">
                <span className="pc-row-title">{draftTitle(d, t)}</span>
                <span className="pc-row-sub">{stamp(episodeLength(d.clips))}</span>
              </span>
              <Button onClick={() => void unbin(d.id)}>{t("Restore")}</Button>
              <Button variant="danger" onClick={() => setGone(d)}>
                {t("Delete Permanently")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <AlertDialog
        open={gone !== null}
        onOpenChange={(o) => (o ? null : setGone(null))}
        title={t("Delete this episode permanently?")}
        description={t("The edit will be deleted from this device. This can’t be undone.")}
        cancelLabel={t("Cancel")}
        actionLabel={t("Delete Permanently")}
        danger
        onAction={() => {
          if (gone) void deleteDraft(gone.id);
          setGone(null);
        }}
      />
    </main>
  );
}
