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
import { type PodcastProps, stamp, type T } from "./face.ts";
import { RoomBookingSheet } from "./room-sheet.tsx";
import { ShowSheet } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./podcast.css";

export const PODCAST_PICTURE = { app: { icon: "a-wave", color: "clay" } } as const;

export function PodcastPage(props: PodcastProps): ReactNode {
  const { useStudio, useApps, renderFactorySlot, go, sub, t, backTo } = props;
  const snap = useStudio((s) => s);
  const title = useApps((apps) => apps.find((a) => a.name === "podcast")?.title ?? t("播客"));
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
      <PageBar title={title} picture={null} back={{ label: t("返回单集列表"), go: () => (props.up ? props.up(epBack) : go(epBack)) }} />
    );
    return (
      <div className="frame pc-page">
        {renderFactorySlot(
          "city.bar",
          { title, picture: PODCAST_PICTURE, goBack: epBack, backLabel: t("返回单集列表") },
          { fallback: plainEp },
        )}
        {renderFactorySlot("city.line", {})}
        {!snap.loaded ? (
          <main className="pc-bin">
            <SectionSkeleton variant="reader" label={t("正在打开")} />
          </main>
        ) : (
          <EmptyState
            title={t("还没有单集")}
            action={
              <Button variant="primary" onClick={() => (props.up ? props.up(epBack) : go(epBack))}>
                {t("返回单集列表")}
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
      title={inBin ? t("回收站") : title}
      picture={null}
      back={
        inBin
          ? { label: t("返回单集列表"), go: () => (props.up ? props.up("/podcast") : go("/podcast")) }
          : { label: from === "/" ? t("返回桌面") : t("返回"), go: goBack }
      }
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    {
      title,
      ...(inBin ? { subTitle: t("回收站"), goBack: "/podcast", backLabel: t("返回单集列表") } : from === "/" ? {} : { goBack: from }),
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
  const title = useApps((apps) => apps.find((a) => a.name === "podcast")?.title ?? t("播客"));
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
      back={{ label: from === "/" ? t("返回桌面") : t("返回"), go: () => (props.up ? props.up(from) : go(from)) }}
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
        <SectionSkeleton variant="rows" rows={3} label={t("正在打开")} />
      </main>
    </div>
  );
}

function statusOf(d: EpisodeDraft, t: T): { text: string; tone: "" | "ok" } {
  if (d.lastExport && d.lastExport.from >= d.editedAt) return { text: t("已导出"), tone: "ok" };
  if (d.lastExport) return { text: t("导出后又改过"), tone: "" };
  if (d.clips.length === 0) return { text: t("还没有声音"), tone: "" };
  return { text: t("草稿"), tone: "" };
}

export function draftTitle(d: EpisodeDraft, t: T): string {
  return d.title.trim() || t("未命名单集");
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
          {(show?.title || t("播客")).slice(0, 1)}
        </span>
        <div>
          <h2 className="pc-show-title">{show?.title || t("我的播客")}</h2>
          {show?.about && show.about !== show.title ? <p className="pc-muted">{show.about}</p> : null}
          {show?.author ? <p className="pc-muted pc-small">{show.author}</p> : null}
        </div>
        <Button onClick={() => actions.setShowOpen(true)}>{t("节目资料")}</Button>
        <span className="pc-grow" />
        <a className="pc-quiet-link" href="/podcast/bin">
          {t("回收站")}
          {snap.binned.length > 0 ? ` · ${snap.binned.length}` : ""}
        </a>
      </aside>
      <section className="pc-list-wrap" aria-label={t("单集")}>
        <div className="pc-list-head">
          <h2>{t("单集")}</h2>
          <div className="pc-actions">
            {showRoomEntry ? (
              <Button onClick={() => actions.setRoomOpen(true)}>
                {t("预约播客室")}
                {pendingRooms > 0 ? <span className="pc-badge">{pendingRooms}</span> : null}
              </Button>
            ) : null}
            <Button variant="primary" onClick={() => void open()}>
              {t("新建单集")}
            </Button>
          </div>
        </div>
        {!snap.loaded ? (
          <SectionSkeleton variant="rows" rows={4} label={t("正在打开")} />
        ) : snap.drafts.length === 0 ? (
          <EmptyState
            title={t("还没有单集")}
            description={t("新建一期，录音或导入音频，剪好后导出。")}
            action={
              <Button variant="primary" onClick={() => void open()}>
                {t("新建单集")}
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
                    <span className="pc-row-sub">{d.episodeNumber > 0 ? t("第 {n} 期", { n: d.episodeNumber }) : t("未编号")}</span>
                  </a>
                  <span className={`pc-chip${st.tone ? ` ${st.tone}` : ""}`}>{st.text}</span>
                  <span className="pc-mono pc-row-len">{stamp(episodeLength(d.clips))}</span>
                  <span className="pc-row-when pc-muted">{fmt.dateTime(d.updatedAt)}</span>
                  <Menu
                    trigger={
                      <button type="button" className="pc-icon" aria-label={t("更多操作")}>
                        ···
                      </button>
                    }
                    items={[{ label: t("移到回收站"), danger: true, onSelect: () => void bin(d.id) }]}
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
      <p className="pc-muted">{t("回收站里的单集只在这台设备上。永久删除后不能恢复。")}</p>
      {!snap.loaded ? (
        <SectionSkeleton variant="rows" rows={3} label={t("正在打开")} />
      ) : snap.binned.length === 0 ? (
        <EmptyState title={t("回收站是空的")} />
      ) : (
        <ul className="pc-list">
          {snap.binned.map((d) => (
            <li key={d.id} className="pc-row">
              <span className="pc-row-main">
                <span className="pc-row-title">{draftTitle(d, t)}</span>
                <span className="pc-row-sub">{stamp(episodeLength(d.clips))}</span>
              </span>
              <Button onClick={() => void unbin(d.id)}>{t("恢复")}</Button>
              <Button variant="danger" onClick={() => setGone(d)}>
                {t("永久删除")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <AlertDialog
        open={gone !== null}
        onOpenChange={(o) => (o ? null : setGone(null))}
        title={t("永久删除这一期？")}
        description={t("剪辑会从这台设备上删除，不能恢复。")}
        cancelLabel={t("取消")}
        actionLabel={t("永久删除")}
        danger
        onAction={() => {
          if (gone) void deleteDraft(gone.id);
          setGone(null);
        }}
      />
    </main>
  );
}
