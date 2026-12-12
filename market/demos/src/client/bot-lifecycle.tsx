import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { useState } from "react";
import { botRemovalBlock } from "../bots.ts";
import type { DemosBot, DemosSnapshot } from "../model.ts";
import { botTitleOf, type DemosFace, type DemosProps, type DemosTranslator, outcomeErrorMessage } from "./shared.ts";
import type { DemosUiActions } from "./store.ts";

interface Removal {
  readonly bot: DemosBot;
  readonly deviceOnly: boolean;
  readonly me: string;
  readonly city: string | null;
}

export function useBotLifecycle({
  snap,
  saveBot,
  configure,
  uiActions,
  toast,
  t,
}: {
  readonly snap: DemosSnapshot;
  readonly saveBot: DemosFace["saveBot"];
  readonly configure: DemosFace["configure"];
  readonly uiActions: DemosUiActions;
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}) {
  const [pending, setPending] = useState<Removal | null>(null);
  const [saving, setSaving] = useState(false);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const requestDelete = (id: string) => {
    const bot = snap.bots.find((item) => item.id === id);
    if (!bot || saving) return;
    const blocked = botRemovalBlock(snap, id);
    if (blocked) {
      toast(t(blocked), true);
      return;
    }
    setPending({ bot, me: snap.me, city: snap.city, deviceOnly: !snap.managedBotIds.includes(id) });
  };

  const change = async (bot: DemosBot, deviceOnly: boolean, restore: boolean): Promise<void> => {
    if (saving || snap.busy || snap.cityClosed) return;
    const next = restore
      ? bot
      : snap.activeBot.id === bot.id
        ? (snap.bots.find((item) => item.id !== bot.id && !snap.hiddenBots.includes(item.id)) ??
          snap.bots.find((item) => item.id !== bot.id))
        : undefined;
    setSaving(true);
    try {
      const res = await saveBot({ id: bot.id, name: bot.name, deviceOnly, ...(restore ? { restore: true } : { remove: true }) });
      if (!res.ok) {
        toast(outcomeErrorMessage(res, t("Couldn’t save Agent settings. Try again.")), true);
        return;
      }
      uiActions.closeBotEditor();
      uiActions.setAllAgentsOpen(false);
      if (restore || snap.activeBot.id === bot.id) uiActions.setDrawerOpen(false);
      if (next) void configure({ bot: next.id });
    } finally {
      setSaving(false);
    }
  };

  const current =
    pending &&
    pending.me === snap.me &&
    pending.city === snap.city &&
    snap.bots.some((bot) => bot.id === pending.bot.id && bot.updatedAt === pending.bot.updatedAt)
      ? pending
      : null;
  return {
    saving,
    requestDelete,
    restore: (bot: DemosBot) => void change(bot, !snap.managedBotIds.includes(bot.id), true),
    dialog: current ? (
      <div ref={setHost} className="dm-removal-host">
        {host ? (
          <AlertDialog
            container={host}
            open
            danger
            title={t("Delete “{name}”?", { name: botTitleOf(current.bot, t) })}
            description={
              current.deviceOnly
                ? t("Only on this device. You can restore it in All Bots.")
                : t("This deletes the Bot for all coordinators. Conversation and files are kept.")
            }
            cancelLabel={t("Cancel")}
            actionLabel={t("Delete Bot")}
            onOpenChange={(open) => {
              if (!open) setPending(null);
            }}
            onAction={() => void change(current.bot, current.deviceOnly, false)}
          />
        ) : null}
      </div>
    ) : null,
  };
}
