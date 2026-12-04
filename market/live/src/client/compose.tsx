import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { PenLine } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { SAY_MAX, type Thought } from "../model.ts";
import { moderates, stage } from "../phase.ts";
import type { RoomProps } from "./face.ts";
import { runner, Slip } from "./parts.tsx";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

/** Why the person may not write in the room now, in their words; "" when they may. */
export function useWhy({ e, useNow, useCity, t }: RoomProps): string {
  const at = useNow((n) => stage(e, n));
  const closed = useCity((c) => c.closed !== undefined);
  if (closed) return t("This city has closed. You can no longer write thoughts.");
  if (at === "over") return t("This event has ended. You can no longer write thoughts.");
  if (at === "early") return t("You can write a thought once the event starts.");
  return e.canWrite ? "" : t("Check in to write a thought.");
}

/**
 * What stands where the box to write in goes until the person first writes or likes in the room: the room's most liked
 * thoughts (Room.primer), each to like, and 开始写, which opens the box (`onStart`).
 */
export function Primer({
  e,
  room,
  like,
  hide,
  toast,
  t,
  useLive,
  useName,
  onStart,
}: RoomProps & { readonly onStart: () => void }): ReactNode {
  const me = useLive((l) => l.me);
  const run = runner(toast);
  return (
    <section className="lv-primer" aria-label={t("See what others are saying first")}>
      <h2 className="lv-h">{t("See what others are saying first")}</h2>
      <ul className="lv-feed lv-stack">
        {room.primer.map((a) => (
          <Slip
            key={a.id}
            a={a}
            me={me}
            ended={false}
            time={fmt.clock(a.at, e.tz)}
            mod={moderates(e, me)}
            onLike={(on) => run(() => like(e.id, a.id, on))}
            onHide={run(() => hide(e.id, a.id))}
            useName={useName}
            t={t}
          />
        ))}
      </ul>
      <div className="lv-primer-go">
        <button type="button" className="lv-btn solid" onClick={onStart}>
          <PenLine size={16} aria-hidden="true" />
          {t("Start writing")}
        </button>
      </div>
    </section>
  );
}

/**
 * The box to write in, at the head of the room's timeline: the person's sigil beside a field that grows with what they
 * write between two and eight lines (then scrolls), the count once near the limit, and 发布. With `focus` the field
 * takes the focus as the box opens. With `re` it is the box under that thought to answer it: no sigil, the field taken
 * at once, and 取消 to close it.
 */
export function Compose({
  e,
  say,
  toast,
  t,
  useStore,
  useLive,
  actions,
  focus = false,
  re,
}: RoomProps & { readonly focus?: boolean; readonly re?: Thought }): ReactNode {
  const me = useLive((l) => l.me);
  const anonOn = useLive((l) => l.anon === true);
  const [named, setNamed] = useState(false);
  const to = re?.id;
  const key = to === undefined ? e.id : `${e.id} ${to}`;
  const text = useStore((s) => s.drafts[key] ?? "");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focus || to !== undefined) field.current?.focus({ preventScroll: true });
  }, [focus, to]);
  const send = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const options = { ...(anonOn && named ? { named: true } : {}), ...(to === undefined ? {} : { re: to }) };
      await (Object.keys(options).length ? say(e.id, text, options) : say(e.id, text));
      actions.setDraft(key, "");
      setNamed(false);
      if (to !== undefined) actions.setReply(e.id, "");
    } catch (x) {
      toast(said(x), true);
    }
    setBusy(false);
  };
  const hint = to === undefined ? t("What are you thinking right now?") : t("Share how you see it differently");
  return (
    <form className={to === undefined ? "lv-compose" : "lv-compose lv-reply"} onSubmit={send}>
      {to === undefined ? (
        <span className="lv-av" aria-hidden="true">
          {me ? <Sigil value={me} size={40} /> : null}
        </span>
      ) : null}
      <div className="lv-write">
        <textarea
          ref={field}
          className="lv-tx"
          dir="auto"
          rows={2}
          value={text}
          maxLength={SAY_MAX}
          placeholder={hint}
          aria-label={hint}
          onChange={(ev) => actions.setDraft(key, ev.target.value)}
        />
        <div className="lv-line">
          {anonOn ? (
            <fieldset className="lv-seg" aria-label={t("Name to show")}>
              <button type="button" aria-pressed={!named} onClick={() => setNamed(false)}>
                {t("Anonymous")}
              </button>
              <button type="button" aria-pressed={named} onClick={() => setNamed(true)}>
                {t("Name")}
              </button>
            </fieldset>
          ) : null}
          <span className={`lv-r${text.length >= SAY_MAX - 20 ? " near" : ""}`}>
            {text.length}/{SAY_MAX}
          </span>
          {to === undefined ? null : (
            <button type="button" className="lv-btn quiet lv-quit" onClick={() => actions.setReply(e.id, "")}>
              {t("Cancel")}
            </button>
          )}
          <button type="submit" className="lv-btn solid lv-go" disabled={busy || !text.trim()}>
            {t("Publish")}
          </button>
        </div>
      </div>
    </form>
  );
}
