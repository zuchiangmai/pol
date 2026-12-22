import { lang } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ConnectionControl, GeneratedCard } from "@pol/ui-kit/generative";
import { type ReactNode, useRef, useState } from "react";
import { appAccess } from "../chat.ts";
import type { Binding } from "../mention-bindings.ts";
import { type DemosImChannel, type DemosSnapshot, resolveBotConnectedPlugins, SYSTEM_PLUGIN_APPS } from "../model.ts";
import { AppBadge, resolveAppBadgeMeta, type ShellAppLike, TELEGRAM_APP_ID } from "./app-badge.tsx";
import { botTitleOf, type DemosFace, type DemosTranslator, outcomeErrorMessage } from "./shared.ts";

export function personalTelegram(snap: DemosSnapshot): DemosImChannel | undefined {
  if (snap.scope !== "self" || snap.activeBot.scope !== "self" || snap.activeBot.id === "city") return undefined;
  return snap.imChannels?.find((c) => c.platform === "telegram" && c.owner === snap.me && c.bot === snap.activeBot.id);
}

interface ApplicationMention {
  readonly id: string;
  readonly name: string;
  readonly connected: boolean;
  readonly status: string;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
}

export function applicationMentions(
  snap: DemosSnapshot,
  t: DemosTranslator,
  telegram: boolean,
  shellApps?: readonly ShellAppLike[],
): ApplicationMention[] {
  const apps: ApplicationMention[] = [];
  const seen = new Set<string>();
  if (telegram && snap.mode === "agent") {
    const channel = personalTelegram(snap);
    const connected = Boolean(channel?.enabled && channel.status === "connected");
    const status = !channel
      ? t("Connect")
      : !channel.enabled
        ? t("Paused")
        : connected
          ? t("Connected")
          : channel.status === "pending_claim"
            ? t("Awaiting Start")
            : t("Needs Attention");
    apps.push({ id: TELEGRAM_APP_ID, name: "Telegram", connected, status });
  }
  const authorized = new Set(resolveBotConnectedPlugins(snap.activeBot, snap.plugins, snap.disabledPlugins));
  for (const plugin of snap.plugins) {
    const { app } = plugin;
    if (SYSTEM_PLUGIN_APPS.has(app) || seen.has(app) || !/^[a-z][a-z0-9-]{0,63}$/.test(app)) continue;
    seen.add(app);
    const connected = authorized.has(app);
    const meta = resolveAppBadgeMeta({ app, plugins: snap.plugins, shellApps, t });
    apps.push({
      id: app,
      name: meta.title,
      connected,
      status: connected ? t("Connected") : t("Connect"),
      icon: meta.mark?.icon,
      color: meta.mark?.color,
    });
  }
  const activeLocale = lang();
  return apps.sort(
    (a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name, activeLocale) || a.id.localeCompare(b.id),
  );
}

type Props = {
  readonly snap: DemosSnapshot;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly t: DemosTranslator;
  readonly configure: DemosFace["configure"];
  readonly saveBot?: DemosFace["saveBot"] | undefined;
  readonly onTelegram?: ((text: string, bound?: boolean) => Promise<boolean | "busy">) | undefined;
  readonly open: () => void;
};

function MentionConnection({
  snap,
  shellApps,
  t,
  configure,
  saveBot,
  onTelegram,
  open,
  app,
}: Props & { readonly app: ApplicationMention }): ReactNode {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const bot = snap.activeBot;
  const telegram = app.id === TELEGRAM_APP_ID;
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
  const connect = async (): Promise<void> => {
    if (disabled || lock.current) return;
    if (manage) {
      open();
      return;
    }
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
      <ConnectionControl
        title={app.name}
        icon={<AppBadge app={app.id} icon={app.icon} color={app.color} plugins={snap.plugins} shellApps={shellApps} />}
        state={state}
        status={status}
      >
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

export function useMentionConnections({ bindings, ...props }: Props & { readonly bindings: readonly Binding[] }): {
  readonly blocked: boolean;
  readonly telegram: boolean;
  readonly node: ReactNode;
} {
  const { snap, shellApps, t, onTelegram } = props;
  const mentions = bindings.filter((b) => b.kind === "app");
  const telegram = mentions.some((b) => b.id === TELEGRAM_APP_ID);
  const inScope = snap.scope === "self" && snap.activeBot.scope === "self" && snap.canManageCity && !snap.cityClosed;
  const available = mentions.length && inScope ? applicationMentions(snap, t, Boolean(onTelegram), shellApps) : [];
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
