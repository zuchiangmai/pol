import { Sigil } from "@pol/ui-kit/figures";
import { type FormEvent, type ReactNode, useState } from "react";
import { SAY_MAX } from "../model.ts";
import { stage, writes } from "../phase.ts";
import type { RoomProps } from "./face.ts";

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
 * The box to write in, at the head of the room's timeline: the person's sigil beside a field that grows with what they
 * write between two and eight lines (then scrolls), the count once near the limit, and 发布.
 */
export function Compose({ e, say, toast, t, useStore, useLive, actions }: RoomProps): ReactNode {
  const me = useLive((l) => l.me);
  const text = useStore((s) => s.drafts[e.id] ?? "");
  const [busy, setBusy] = useState(false);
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
          {text.length >= SAY_MAX - 40 ? (
            <span className="lv-r">
              {text.length}/{SAY_MAX}
            </span>
          ) : null}
          <button type="submit" className="lv-btn solid lv-go" disabled={busy || !text.trim()}>
            {t("发布")}
          </button>
        </div>
      </div>
    </form>
  );
}
