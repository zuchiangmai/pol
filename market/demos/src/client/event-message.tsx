import { lang } from "@pol/locale/words";
import { useLayoutEffect, useRef, useState } from "react";
import { DrawerIcon } from "./drawer-icon.tsx";
import type { HomeContext } from "./event-home.tsx";
import type { EventNotice, EventRow } from "./event-rules.ts";
import type { DemosProps, DemosTranslator, MaterialSources } from "./shared.ts";

const delay = 15 * 60_000;
export function chatTime(at: number) {
  return new Intl.DateTimeFormat(lang(), { hour: "2-digit", minute: "2-digit" }).format(at);
}

function shortDate(at: number) {
  return new Intl.DateTimeFormat(lang(), { month: "short", day: "numeric" }).format(at);
}

function dayLabel(at: number, now: number, t: DemosTranslator) {
  return new Date(at).toDateString() === new Date(now).toDateString() ? t("Today") : shortDate(at);
}

function invitation(e: EventRow, at: number, topic: string, t: DemosTranslator, sources: MaterialSources | undefined, upload?: boolean) {
  if (e.ended) {
    if (sources && !upload) return t("Would you like me to generate content from the event materials?");
    switch (sources) {
      case "pair":
        return t("Your event is over. Want to upload more materials or generate content from the recording and slides?");
      case "recording":
        return t("I found the recording. Want to upload slides or generate content from the recording?");
      case "slides":
        return t("I found the slides. Want to upload a recording or generate content from the slides?");
      case "article":
        return t("There’s already an article. Want to upload more materials or generate something else?");
      case "other":
        return t("Want to upload more materials or generate content from what’s here?");
      case "empty":
        return t("Your event is over. Want to upload recordings, slides or photos?");
      default:
        return t("The event you hosted is over. Want to see how it went?");
    }
  }
  if (e.relation === "public")
    return topic.trim()
      ? t("I found an event that matches “{topic}”.", { topic: topic.trim() })
      : t("You asked me to look for upcoming events. How about this one?");
  if (e.start <= at)
    return e.relation === "host" ? t("Your event is underway. Do you need the event page?") : t("The event you signed up for is underway.");
  if (e.start - at <= 3600000) {
    const time = new Intl.RelativeTimeFormat(lang()).format(Math.ceil((e.start - at) / 60000), "minute");
    return e.relation === "host" ? t("Your event starts {time}.", { time }) : t("The event you signed up for starts {time}.", { time });
  }
  return e.relation === "host"
    ? t("You’re hosting this event soon. Want to check the details?")
    : t("You signed up for this event. Should I remind you before it starts?");
}

type CoverFile = Extract<EventRow["cover"], { cid: string }>;
function FileCover({ file, useFile }: { file: CoverFile; useFile: DemosProps["useFile"] }) {
  const url = useFile(file.cid, file.type);
  return url ? <CoverImage url={url} /> : null;
}

function CoverImage({ url }: { url: string }) {
  const [failed, fail] = useState<string>();
  if (url === failed) return null;
  return <img className="dm-notice-art" src={url} alt="" referrerPolicy="no-referrer" onError={() => fail(url)} />;
}

export type MaterialAction = "check" | "create" | "replay" | "brief" | "intro";

export function materialRequest(action: MaterialAction, t: DemosTranslator) {
  switch (action) {
    case "check":
      return t(
        "Only list the latest public materials for this event. Check recording and transcript coverage, slide access, photos and existing articles. Flag any gaps. Don’t write or publish anything.",
      );
    case "intro":
      return t(
        "Write a short article with sources introducing the original public article for this event. Ask me if you can’t find it. Don’t edit the original or publish anything.",
      );
    case "brief":
      return t(
        "Write a short article with sources using only verified public materials from this event. Ask me for missing details. Don’t publish.",
      );
    case "create":
      return t(
        "Check the latest public materials for this event and draft an independent 7:2:1 Recap combining the recording, slides, and event photos. Don’t publish.",
      );
    case "replay":
      return t(
        "Check the latest public materials for this event, align slide page turns to the recording transcript, and propose creating a Replay.",
      );
  }
}

function MaterialActions({
  context,
  event,
  sources,
  upload,
  hasReplay,
  canPairReplay,
  send,
  link,
  disabled,
  t,
}: {
  context: HomeContext;
  event: EventRow;
  sources: MaterialSources;
  upload: boolean;
  hasReplay?: boolean | undefined;
  canPairReplay?: boolean | undefined;
  send: (action: MaterialAction) => void;
  link: (question: string) => void;
  disabled: boolean;
  t: DemosTranslator;
}) {
  const [tab, setTab] = useState<"organize" | "generate">();
  const panel = useRef<HTMLDivElement>(null);
  const any = sources !== "empty";
  const toggle = (next: typeof tab) => setTab((old) => (old === next ? undefined : next));
  useLayoutEffect(() => {
    if (!any) setTab(undefined);
    else if (tab) panel.current?.scrollIntoView?.({ block: "nearest" });
  }, [tab, any]);
  return (
    <>
      <div className="dm-material-summary">
        {context.renderSlot("demos.materials", { sub: event.ref, view: "summary" }, { entryKey: "archive" })}
        {any && (
          <button type="button" className="dm-event-organize" aria-expanded={tab === "organize"} onClick={() => toggle("organize")}>
            <span>{t("Organize Materials")}</span>
            <DrawerIcon icon="chevron" />
          </button>
        )}
      </div>
      <div className="dm-notice-actions dm-material-actions">
        {upload && context.renderSlot("demos.materials", { sub: event.ref }, { entryKey: "archive" })}
        {any && (
          <button type="button" className="dm-event-generate" aria-expanded={tab === "generate"} onClick={() => toggle("generate")}>
            <DrawerIcon icon="skill" />
            <span>{t("Generate Content")}</span>
          </button>
        )}
      </div>
      {any && tab && (
        <div className="dm-material-panel" ref={panel}>
          {tab === "organize" ? (
            <>
              {context.renderSlot("demos.materials", { sub: event.ref, view: "organized" }, { entryKey: "archive" })}
              <small>{t("Check the recording, transcript, slides and existing articles without writing anything.")}</small>
              <button
                type="button"
                className="dm-event-check"
                disabled={disabled}
                onClick={() => {
                  setTab(undefined);
                  send("check");
                }}
              >
                <DrawerIcon icon="search" />
                {t("Check Materials")}
              </button>
            </>
          ) : (
            <>
              {sources === "pair" ? (
                <>
                  <div className="dm-edition">
                    <DrawerIcon icon="edit" />
                    <span>
                      <strong>{t("Recap")}</strong>
                      <small>{t("Write an independent Recap from the recording, slides, and event photos.")}</small>
                    </span>
                  </div>
                  <button type="button" className="dm-event-create" disabled={disabled} onClick={() => send("create")}>
                    <DrawerIcon icon="skill" />
                    {t("Generate Recap")}
                  </button>
                  {!hasReplay ? (
                    <button type="button" className="dm-event-replay" disabled={disabled} onClick={() => send("replay")}>
                      <DrawerIcon icon="skill" />
                      {t("Create Replay")}
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  <div className="dm-edition">
                    <DrawerIcon icon="edit" />
                    <span>
                      <strong>{sources === "article" ? t("Recap Introduction") : t("Short Post")}</strong>
                      <small>
                        {sources === "article"
                          ? t("Introduce the existing Recap without changing it.")
                          : t("Use the public materials you have. For a Replay, add both a recording and slides.")}
                      </small>
                    </span>
                  </div>
                  <button
                    type="button"
                    className="dm-event-brief"
                    disabled={disabled}
                    onClick={() => send(sources === "article" ? "intro" : "brief")}
                  >
                    <DrawerIcon icon="skill" />
                    {sources === "article" ? t("Generate Introduction") : t("Generate Post")}
                  </button>
                  {sources === "article" && !hasReplay && canPairReplay ? (
                    <button type="button" className="dm-event-replay" disabled={disabled} onClick={() => send("replay")}>
                      <DrawerIcon icon="skill" />
                      {t("Create Replay")}
                    </button>
                  ) : null}
                </>
              )}
              <button
                type="button"
                className="dm-event-custom"
                disabled={disabled}
                onClick={() => {
                  setTab(undefined);
                  link(t("What would you like to make from this event’s materials?"));
                }}
              >
                <DrawerIcon icon="edit" />
                {t("Custom Request")}
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}

export function EventMessage({
  context,
  event: e,
  notice,
  go,
  useFile,
  t,
  send,
  link,
  disabled,
}: {
  context: HomeContext;
  event: EventRow;
  notice: EventNotice;
  go: DemosProps["go"];
  useFile: DemosProps["useFile"];
  t: DemosTranslator;
  send: (action: MaterialAction) => void;
  link: (question: string) => void;
  disabled: boolean;
}) {
  const { calendar, reminders } = context;
  const { at } = calendar;
  const forArchive = e.ended && Boolean(e.archive);
  const before = e.start - delay;
  const dismiss = () => reminders.respond(notice.key, "dismiss");
  const snooze = (until: number) => reminders.respond(notice.key, until);
  const upcoming = !e.ended && before > at;
  const stamp = (
    <div className="dm-time-divider">
      {dayLabel(notice.at, at, t)} · {chatTime(notice.at)}
    </div>
  );
  if (notice.state === "snoozed" && notice.until)
    return (
      <div className="dm-notice-group">
        {stamp}
        <p className="dm-bot-bubble">
          {t("I’ll remind you about “{title}” at {time} in this chat.", {
            title: e.title,
            time:
              new Date(notice.until).toDateString() === new Date(at).toDateString()
                ? chatTime(notice.until)
                : [shortDate(notice.until), chatTime(notice.until)].join(" "),
          })}
        </p>
      </div>
    );
  const day = shortDate(e.start);
  const nextDay = new Date(e.start).toDateString() !== new Date(e.end).toDateString();
  const range = `${chatTime(e.start)} – ${nextDay ? `${shortDate(e.end)} ` : ""}${chatTime(e.end)}`;
  const availability = forArchive ? context.materials.get(e.ref) : undefined;
  const summary = invitation(e, notice.at, reminders.prefs.topic, t, availability?.sources, availability?.canUpload);
  return (
    <div className="dm-notice-group" aria-live="polite">
      {stamp}
      <p className="dm-bot-bubble dm-invitation" dir="auto">
        {summary}
      </p>
      {notice.state === "accepted" ? (
        <button type="button" className="dm-notice-receipt" onClick={() => go(e.href)}>
          <DrawerIcon icon="page" />
          <span dir="auto">{e.title}</span>
          <DrawerIcon icon="chevron" />
        </button>
      ) : (
        <>
          <article className="dm-event-card" aria-label={e.title}>
            <button className="dm-notice-detail" type="button" onClick={() => go(e.href)}>
              {e.cover && ("url" in e.cover ? <CoverImage url={e.cover.url} /> : <FileCover file={e.cover} useFile={useFile} />)}
              <span className="dm-notice-datestamp" aria-hidden="true">
                <span>{new Intl.DateTimeFormat(lang(), { month: "short" }).format(e.start)}</span>
                {new Date(e.start).getDate()}
              </span>
              <span className="dm-notice-body">
                <span className="dm-notice-title">
                  <strong dir="auto">{e.title}</strong>
                  <DrawerIcon icon="open" />
                </span>
                <span className="dm-notice-meta">
                  <span>
                    <DrawerIcon icon="routine" />
                    <bdi>
                      <span className="dm-notice-day">{day} · </span>
                      {range}
                    </bdi>
                  </span>
                  {e.place && (
                    <span>
                      <DrawerIcon icon="location" />
                      <bdi>{e.place}</bdi>
                    </span>
                  )}
                </span>
              </span>
            </button>
            {availability ? (
              <MaterialActions
                context={context}
                event={e}
                sources={availability.sources}
                upload={availability.canUpload}
                hasReplay={availability.hasReplay}
                canPairReplay={availability.canPairReplay}
                send={send}
                link={link}
                disabled={disabled}
                t={t}
              />
            ) : (
              <div className="dm-notice-actions">
                <button type="button" className="dm-notice-view" onClick={() => go(e.href)}>
                  {t("View Event")}
                  <DrawerIcon icon="arrow" />
                </button>
                {upcoming && (
                  <button type="button" className="dm-notice-before" onClick={() => snooze(before)}>
                    <DrawerIcon icon="bell" />
                    {t("15 Min Before")}
                  </button>
                )}
              </div>
            )}
          </article>
          <div className="dm-notice-tools">
            <button type="button" onClick={() => link(summary)} disabled={disabled}>
              <DrawerIcon icon="reply" />
              {t("Reply")}
            </button>
            {availability && (
              <button type="button" onClick={() => snooze(at + delay)}>
                <DrawerIcon icon="bell" />
                {t("In 15 Min")}
              </button>
            )}
            <button type="button" onClick={dismiss}>
              {t("Dismiss")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
