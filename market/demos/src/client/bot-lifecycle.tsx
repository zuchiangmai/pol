import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { useEffect, useRef, useState } from "react";
import { botRemovalBlock } from "../bots.ts";
import type { SaveBotInput } from "../commands.ts";
import { type DemosBot, type DemosSnapshot, encodeBotIconSpec, parseBotIconSpec } from "../model.ts";
import { botTitleOf, type DemosFace, type DemosProps, type DemosTranslator, outcomeErrorMessage } from "./shared.ts";
import type { DemosUiActions } from "./store.ts";

interface Removal {
  readonly bot: DemosBot;
  readonly deviceOnly: boolean;
  readonly me: string;
  readonly city: string | null;
}

function copyName(bot: DemosBot, snap: DemosSnapshot, t: DemosTranslator): string {
  const taken = new Set([...snap.bots, ...snap.deletedBots].map((entry) => botTitleOf(entry, t)));
  const title = botTitleOf(bot, t);
  const overhead = t("Copy of {name}", { name: "" }).length;
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? "" : ` ${index}`;
    const name = title
      .slice(0, 120 - overhead - suffix.length)
      .replace(/\p{Surrogate}$/u, "")
      .trimEnd();
    const candidate = t("Copy of {name}", { name }) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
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
  const inFlight = useRef(false);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const [createdId, setCreatedId] = useState<string>();
  useEffect(() => {
    if (!createdId || snap.activeBot.id !== createdId) return;
    composerInputRef.current?.focus();
    setCreatedId(undefined);
  }, [createdId, snap.activeBot.id]);

  const save = async (input: SaveBotInput): Promise<DemosBot | undefined> => {
    if (inFlight.current || !snap.me || snap.busy || snap.cityClosed) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const res = await saveBot(input);
      if (!res.ok) {
        toast(outcomeErrorMessage(res, t("Couldn’t save Agent settings. Try again.")), true);
        return;
      }
      if (!input.id) {
        uiActions.setDrawerOpen(false);
        uiActions.setAllAgentsOpen(false);
        uiActions.syncDraftBot(res.data.bot.id);
        setCreatedId(res.data.bot.id);
      }
      return res.data.bot;
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const duplicate = (bot: DemosBot) => {
    if (
      (bot.scope === "city" && !snap.canManageCity) ||
      !snap.bots.some((entry) => entry.id === bot.id && entry.updatedAt === bot.updatedAt)
    ) {
      toast(t("This Bot has changed. Reopen it and try again."), true);
      return;
    }
    const { shape, tone } = parseBotIconSpec(bot);
    void save({
      name: copyName(bot, snap, t),
      icon: encodeBotIconSpec(shape, tone),
      scope: bot.scope,
      prompt: bot.prompt,
      plugins: bot.plugins,
    });
  };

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
    const saved = await save({ id: bot.id, name: bot.name, deviceOnly, ...(restore ? { restore: true } : { remove: true }) });
    if (!saved) return;
    uiActions.closeBotEditor();
    uiActions.setAllAgentsOpen(false);
    if (restore || snap.activeBot.id === bot.id) uiActions.setDrawerOpen(false);
    if (next) void configure({ bot: next.id });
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
    save,
    duplicate,
    composerInputRef,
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
              current.deviceOnly || current.bot.scope === "self"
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
