import { Button } from "@pol/ui-kit/button";
import { ConnectionControl, GeneratedCard } from "@pol/ui-kit/generative";
import { useRef, useState } from "react";
import { appAccess } from "../chat.ts";
import type { Binding } from "../mention-bindings.ts";
import { type DemosSnapshot, resolveBotConnectedPlugins, SYSTEM_PLUGIN_APPS } from "../model.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import { botTitleOf, type DemosFace, type DemosTranslator, outcomeErrorMessage, pluginTitleOf } from "./shared.ts";

export const TELEGRAM_APP = "im:telegram";

export function personalTelegram(snap: DemosSnapshot) {
  if (snap.scope !== "self" || snap.activeBot.scope !== "self" || snap.activeBot.id === "city") return;
  return snap.imChannels?.find((c) => c.platform === "telegram" && c.owner === snap.me && c.bot === snap.activeBot.id);
}

type Application = {
  id: string;
  name: string;
  connected: boolean;
  status: string;
};

export function applicationMentions(snap: DemosSnapshot, t: DemosTranslator, telegram: boolean) {
  const apps: Application[] = [];
  const seen = new Set<string>();
  if (telegram && snap.mode === "agent") {
    const channel = personalTelegram(snap);
    const connected = !!channel?.enabled && channel.status === "connected";
    const status = !channel
      ? t("Connect")
      : !channel.enabled
        ? t("Paused")
        : connected
          ? t("Connected")
          : channel.status === "pending_claim"
            ? t("Awaiting Start")
            : t("Needs Attention");
    apps.push({ id: TELEGRAM_APP, name: "Telegram", connected, status });
  }
  const authorized = new Set(resolveBotConnectedPlugins(snap.activeBot, snap.plugins, snap.disabledPlugins));
  for (const { app, title } of snap.plugins) {
    if (SYSTEM_PLUGIN_APPS.has(app) || seen.has(app) || !/^[a-z][a-z0-9-]{0,63}$/.test(app)) continue;
    seen.add(app);
    const connected = authorized.has(app);
    apps.push({ id: app, name: pluginTitleOf(app, title, undefined, t), connected, status: connected ? t("Connected") : t("Connect") });
  }
  return apps.sort((a, b) => Number(b.connected) - Number(a.connected));
}

type Props = {
  snap: DemosSnapshot;
  t: DemosTranslator;
  configure: DemosFace["configure"];
  saveBot?: DemosFace["saveBot"] | undefined;
  onTelegram?: ((text: string, bound?: boolean) => Promise<boolean | "busy">) | undefined;
  open: () => void;
};

function MentionConnection({ snap, t, configure, saveBot, onTelegram, open, app }: Props & { app: Application }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const bot = snap.activeBot;
  const telegram = app.id === TELEGRAM_APP;
  const channel = telegram ? personalTelegram(snap) : undefined;
  const { grantBot, device } = appAccess(snap, app.id);
  const manage = telegram ? channel?.enabled === false : grantBot && (!saveBot || (!bot.restored && bot.plugins.length >= 32));
  const status =
    telegram && channel
      ? [botTitleOf(bot, t), app.status].join(" · ")
      : !telegram && !grantBot && device
        ? t("Bots on This Device")
        : botTitleOf(bot, t);
  const label = manage ? t("Connect Apps") : error ? t("Try Again") : channel ? t("Continue Setup") : t("Connect");
  const disabled = working || snap.busy || snap.cityClosed || !snap.canManageCity;
  const connect = async () => {
    if (disabled || lock.current) return;
    if (manage) return open();
    lock.current = true;
    setWorking(true);
    setError("");
    const fallback = telegram
      ? t("Couldn’t refresh Telegram. Open Connect Apps and try again.")
      : t("Couldn’t save Agent settings. Try again.");
    try {
      if (telegram) {
        if ((await onTelegram?.("Connect Telegram", true)) !== true) setError(fallback);
        return;
      }
      const result = grantBot
        ? await saveBot?.({ id: bot.id, name: bot.name, plugins: bot.restored ? [app.id] : [...bot.plugins, app.id] })
        : await configure({ disabledPlugins: snap.disabledPlugins.filter((id) => id !== app.id) });
      if (!result?.ok) setError(result ? t(outcomeErrorMessage(result, fallback)) : fallback);
    } catch {
      setError(fallback);
    } finally {
      setWorking(false);
      lock.current = false;
    }
  };
  const state = working ? "working" : error ? "failed" : "pending";
  return (
    <GeneratedCard
      kind="authorization"
      state={state}
      className="dm-mention-connect"
      data-control="mention-connect"
      data-plugin-app={app.id}
      aria-label={t("Connect Apps")}
    >
      <ConnectionControl title={app.name} icon={<DrawerIcon icon={telegram ? "telegram" : "apps"} />} state={state} status={status}>
        <Button
          type="button"
          data-emphasis="primary"
          variant="primary"
          disabled={disabled}
          aria-label={label === t("Connect") ? t("Connect {app}", { app: app.name }) : label}
          onClick={() => void connect()}
        >
          {working ? t("Connecting…") : label}
        </Button>
      </ConnectionControl>
      {error ? <p role="alert">{error}</p> : null}
    </GeneratedCard>
  );
}

export function useMentionConnections({ bindings, ...props }: Props & { bindings: readonly Binding[] }) {
  const { snap, t, onTelegram } = props;
  const mentions = bindings.filter((b) => b.kind === "app");
  const telegram = mentions.some((b) => b.id === TELEGRAM_APP);
  const inScope = snap.scope === "self" && snap.activeBot.scope === "self" && snap.canManageCity && !snap.cityClosed;
  const available = mentions.length && inScope ? applicationMentions(snap, t, !!onTelegram) : [];
  const apps = mentions.map((m) => available.find((a) => a.id === m.id && a.name === m.name));
  if (apps.includes(undefined) || (telegram && bindings.length > 1)) {
    return {
      blocked: true,
      telegram,
      node: (
        <div className="dm-alert" role="alert">
          {t("Check the recipient and try again.")}
        </div>
      ),
    };
  }
  const missing = apps.find((app) => app && !app.connected);
  if (!missing) return { blocked: false, telegram, node: null };
  const key = JSON.stringify([
    snap.city,
    snap.me,
    snap.activeBot.id,
    snap.active?.job,
    snap.learning?.current,
    missing.id,
    snap.activeBot.restored,
    snap.activeBot.plugins,
    snap.disabledPlugins,
  ]);
  return { blocked: true, telegram, node: <MentionConnection key={key} {...props} app={missing} /> };
}
