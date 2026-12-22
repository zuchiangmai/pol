import { useEffect, useState } from "react";
import type { WorkInbox } from "../work.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import type { DemosFace, DemosTranslator } from "./shared.ts";
import "./work-attention.css";

const REVIEW_REFRESH_MS = 60_000;

export const taskNeedsReview = (task: WorkInbox["tasks"][number]) =>
  task.mine && ["waiting_review", "needs_attention"].includes(task.status);

export const eventNeedsReview = (item: WorkInbox["editorial"][number]) =>
  item.canOpen && ["needs_recording", "needs_slides", "needs_check", "review", "failed"].includes(item.assignment);

function attention(data: WorkInbox) {
  const tasks = data.tasks.filter(taskNeedsReview);
  const count = tasks.length + data.editorial.filter(eventNeedsReview).length;
  const room = count === 1 && tasks.length === 1 ? data.items.find((item) => item.active && item.taskId === tasks[0]?.id)?.id : undefined;
  return { count, room: room ?? "" };
}

type Props = {
  api: NonNullable<DemosFace["work"]>;
  cityId: string;
  syncing: boolean;
  open: (room: string) => void;
  t: DemosTranslator;
};

export function WorkAttention({ api: { workInbox, peekWorkInbox, onWake }, cityId, syncing, open, t }: Props) {
  const [pending, setPending] = useState<ReturnType<typeof attention> | undefined>(() => {
    const cached = peekWorkInbox?.(cityId);
    return cached ? attention(cached) : undefined;
  });
  useEffect(() => {
    if (syncing) return;
    let live = true;
    let reading = false;
    const refresh = async () => {
      if (reading || document.hidden) return;
      reading = true;
      const result = await workInbox({ cityId }).catch(() => undefined);
      reading = false;
      if (live) setPending(result?.ok ? attention(result.data) : undefined);
    };
    void refresh();
    const off = onWake?.(refresh);
    const timer = setInterval(refresh, REVIEW_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
      off?.();
    };
  }, [cityId, syncing, workInbox, onWake]);
  if (!pending?.count) return null;
  const label = [t("City Work"), t("Needs your attention"), pending.count].join(" · ");
  return (
    <button type="button" className="dm-share-pill dm-work-notice" title={label} aria-label={label} onClick={() => open(pending.room)}>
      <DrawerIcon icon="board" />
      <span className="dm-dock-unread">{pending.count > 9 ? "9+" : pending.count}</span>
    </button>
  );
}
