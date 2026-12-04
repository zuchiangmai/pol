import { recordCodeMap, recordSlug } from "@pol/app-kit";
import { withFrom } from "@pol/contract/routes";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import type { EventSlotOwner } from "@pol-market/events";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import type { LiveEvent, Room } from "../model.ts";
import { moderates } from "../phase.ts";
import type { LiveProps } from "./face.ts";
import { Mini, SeatsSvg } from "./parts.tsx";
import "./live.css";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

type Slot = LiveProps & EventSlotOwner;

const hosting = (role: EventSlotOwner["role"]): boolean => role === "host" || role === "steward";

type Titled = Readonly<{ events: ReadonlyMap<string, Readonly<{ id: string; title: string }>> }>;

const slugOf = (l: Titled, sub: string): string => {
  const e = l.events.get(sub);
  return e ? recordSlug(e.id, e.title, recordCodeMap(l.events.keys())) : sub;
};

/** The day's capsule: how many thoughts the room holds, and the way in. */
export function LiveStrip({ sub, phase, surface, from, useLive, t }: Slot): ReactNode {
  const e = useLive((l) => l.events.get(sub));
  const n = useLive((l) => l.rooms.get(sub)?.open.length ?? 0);
  const slug = useLive((l) => slugOf(l, sub));
  if (phase !== "day" || (surface !== "public" && surface !== "live") || !e?.live || e.state === "cancelled") return null;
  return (
    <a className="lv-pill" href={withFrom(`/live/${slug}`, from)}>
      <span>{t("Enter the room")}</span>
      {n ? <span className="lv-pill-n">{t("{n, plural, one {# thought} other {# thoughts}}", { n })}</span> : null}
    </a>
  );
}

/** After the event, the host's one next step: seal the discussion into the archive, then read the report. */
export function LiveNext(props: Slot): ReactNode {
  const { sub, phase, surface, role, from, useLive, useCity, t } = props;
  const e = useLive((l) => l.events.get(sub));
  const room = useLive((l) => l.rooms.get(sub));
  const me = useLive((l) => l.me);
  const slug = useLive((l) => slugOf(l, sub));
  const closed = useCity((c) => c.closed !== undefined);
  const [sealing, setSealing] = useState(false);
  if (phase !== "after" || surface !== "recap" || !hosting(role) || closed) return null;
  if (!e?.live || !room?.open.length || !moderates(e, me)) return null;
  const { report } = room;
  return (
    <div className="lv-next" data-sealed={report ? "" : undefined}>
      <span className="lv-next-t">
        {report
          ? t("Room discussion sealed: {title}", { title: report.title })
          : t("{n} thoughts from the room aren’t sealed yet", { n: room.open.length })}
        {report ? <Unsent pending={report.pending} /> : null}
      </span>
      {report ? (
        <a className="btn sm" href={withFrom(`/live/${slug}/all`, from)}>
          {t("View report")}
        </a>
      ) : (
        <button type="button" className="btn sm primary" data-collect="" onClick={() => setSealing(true)}>
          {t("Seal into the archive")}
        </button>
      )}
      {sealing ? (
        <SealSheet
          useLive={useLive}
          seal={props.seal}
          draftAbout={props.draftAbout}
          toast={props.toast}
          t={t}
          e={e}
          room={room}
          close={() => setSealing(false)}
        />
      ) : null}
    </div>
  );
}

/** What the room left: its consensus and sealed report, for everyone who may read the event, even once it is off. */
export function LiveRecap({ sub, phase, surface, from, useLive, t }: Slot): ReactNode {
  const e = useLive((l) => l.events.get(sub));
  const room = useLive((l) => l.rooms.get(sub));
  const slug = useLive((l) => slugOf(l, sub));
  if (phase !== "after" || (surface !== "public" && surface !== "recap") || !e || !room) return null;
  const { placed, agree, report } = room;
  if (!room.open.length && !report) return null;
  const head = (
    <>
      <span className="lv-recap-st">
        <SeatsSvg placed={placed} />
      </span>
      <span className="lv-recap-t">
        <b>{t("{n, plural, one {# thought} other {# thoughts}}", { n: room.open.length })}</b>
        <span>{t("{n, plural, one {# person} other {# people}}", { n: placed.total })}</span>
      </span>
    </>
  );
  return (
    <section className="lv-recap lv-fill" aria-label={t("Room consensus")}>
      <h4 className="lv-sec">{t("Room consensus")}</h4>
      {e.live ? (
        <a className="lv-recap-c" href={withFrom(`/live/${slug}/all`, from)}>
          {head}
          <ChevronRight size={20} aria-hidden="true" />
        </a>
      ) : (
        <div className="lv-recap-c">{head}</div>
      )}
      {agree ? (
        <div className="lv-recap-agree">
          <span className="lv-lab">{t("Common ground")}</span>
          <div className="lv-slip">
            <p dir="auto">{agree.text}</p>
          </div>
        </div>
      ) : null}
      {report ? (
        <div className="lv-recap-report">
          <b dir="auto">{report.title}</b>
          {report.about ? <p dir="auto">{report.about}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

function SealSheet({
  e,
  room,
  useLive,
  close,
  seal,
  draftAbout,
  toast,
  t,
}: Pick<LiveProps, "useLive" | "seal" | "draftAbout" | "toast" | "t"> & {
  readonly e: LiveEvent;
  readonly room: Room;
  readonly close: () => void;
}): ReactNode {
  const ai = useLive((l) => l.ai);
  const [title, setTitle] = useState(room.report?.title || t("Live Discussion"));
  const [about, setAbout] = useState(room.report?.about || "");
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [err, setErr] = useState("");

  const fillAbout = async (): Promise<void> => {
    if (drafting || busy) return;
    setDrafting(true);
    setErr("");
    try {
      const next = await draftAbout(e.id);
      if (next) setAbout(next);
    } catch (x) {
      setErr(said(x));
    } finally {
      setDrafting(false);
    }
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setErr(t("Enter a title."));
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await seal(e.id, { title: cleanTitle, about: about.trim() });
      close();
      toast(t("Saved to Archive"));
    } catch (x) {
      setErr(said(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      tone="warm"
      onOpenChange={(on) => {
        if (!on) close();
      }}
      title={t("Save to Archive")}
      closeLabel={t("Close")}
      {...(err ? { error: err } : {})}
    >
      <p className="lv-sheet-lead">
        {t("Save {says} public thoughts from {people} people as a Live report under this event.", {
          people: room.placed.total,
          says: room.open.length,
        })}
      </p>
      <div className="lv-seal-fields">
        <label className="lv-seal-field">
          <span>{t("Title")}</span>
          <input
            type="text"
            className="field"
            maxLength={120}
            value={title}
            onChange={(ev) => setTitle(ev.target.value)}
            autoComplete="off"
          />
        </label>
        <div className="lv-seal-field">
          <div className="lv-seal-label-row">
            <label htmlFor="lv-seal-about">{t("Summary (Optional)")}</label>
            {ai ? (
              <button type="button" className="lv-seal-ai" disabled={drafting || busy} onClick={() => void fillAbout()}>
                {drafting ? t("Generating…") : t("Draft Summary")}
              </button>
            ) : null}
          </div>
          <textarea
            id="lv-seal-about"
            className="field"
            rows={3}
            maxLength={400}
            value={about}
            onChange={(ev) => setAbout(ev.target.value)}
          />
        </div>
      </div>
      <div className="lv-sheet-acts">
        <button type="button" className="lv-sheet-btn primary" disabled={busy} onClick={() => void submit()}>
          {busy ? t("Saving…") : t("Save to Archive")}
        </button>
        <button type="button" className="lv-sheet-btn" onClick={close}>
          {t("Cancel")}
        </button>
      </div>
    </Sheet>
  );
}

export function LiveReview({ sub, useLive, t }: LiveProps): ReactNode {
  const id = sub ?? "";
  const events = useLive((l) => l.events);
  const codes = useMemo(() => recordCodeMap(events.keys()), [events]);
  const e = events.get(id);
  const room = useLive((l) => l.rooms.get(id));
  if (!e || !room?.open.length) return null;
  const { view, placed, agree } = room;
  return (
    <div className="lv-fill lv-cu">
      <dl className="cu-dl">
        <dt>{t("Live")}</dt>
        <dd>
          <a className="lv-cu-a" href={`/live/${recordSlug(e.id, e.title, codes)}/all`}>
            {view ? <Mini placed={placed} /> : null}
            <span>
              {t("{n, plural, one {# thought} other {# thoughts}}, {k, plural, one {# person} other {# people}}", {
                n: room.open.length,
                k: placed.total,
              })}
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </a>
        </dd>
        {agree ? (
          <>
            <dt>{t("Common ground")}</dt>
            <dd className="lv-cu-agree" dir="auto">
              {agree.text}
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}
