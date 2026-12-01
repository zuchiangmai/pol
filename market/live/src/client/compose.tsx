import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { PenLine } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { SAY_MAX } from "../model.ts";
import { moderates, stage, writes } from "../phase.ts";
import type { RoomProps } from "./face.ts";
import { runner, Slip } from "./parts.tsx";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

/** Why the person may not write in the room now, in their words; "" when they may. */
export function useWhy({ e, useLive, useNow, useCity, t }: RoomProps): string {
  const me = useLive((l) => l.me);
  const resident = useLive((l) => l.city.resident);
  const at = useNow((n) => stage(e, n));
  const closed = useCity((c) => c.closed !== undefined);
  if (closed) return t("这座城已关闭，不能再写想法。");
  if (at === "over") return t("活动已结束，不能再写想法");
  if (at === "early") return t("活动开始后可以写想法");
  return writes(e, me, resident ? new Set([me]) : undefined) ? "" : t("签到后可以写想法");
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
    <section className="lv-primer" aria-label={t("先看看大家在说什么")}>
      <h2 className="lv-h">{t("先看看大家在说什么")}</h2>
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
          {t("开始写")}
        </button>
      </div>
    </section>
  );
}

/**
 * The box to write in, at the head of the room's timeline: the person's sigil beside a field that grows with what they
 * write between two and eight lines (then scrolls), the count once near the limit, and 发布. With `focus` the field
 * takes the focus as the box opens.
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
}: RoomProps & { readonly focus?: boolean }): ReactNode {
  const me = useLive((l) => l.me);
  const text = useStore((s) => s.drafts[e.id] ?? "");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focus) field.current?.focus({ preventScroll: true });
  }, [focus]);
  const send = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await say(e.id, text);
      actions.setDraft(e.id, "");
    } catch (x) {
      toast(said(x), true);
    }
    setBusy(false);
  };
  return (
    <form className="lv-compose" onSubmit={send}>
      <span className="lv-av" aria-hidden="true">
        {me ? <Sigil value={me} size={40} /> : null}
      </span>
      <div className="lv-write">
        <textarea
          ref={field}
          className="lv-tx"
          dir="auto"
          rows={2}
          value={text}
          maxLength={SAY_MAX}
          placeholder={t("说说你此刻的想法")}
          aria-label={t("说说你此刻的想法")}
          onChange={(ev) => actions.setDraft(e.id, ev.target.value)}
        />
        <div className="lv-line">
          <span className={`lv-r${text.length >= SAY_MAX - 20 ? " near" : ""}`}>
            {text.length}/{SAY_MAX}
          </span>
          <button type="submit" className="lv-btn solid lv-go" disabled={busy || !text.trim()}>
            {t("发布")}
          </button>
        </div>
      </div>
    </form>
  );
}
