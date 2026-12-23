import { containsTelegramToken, validTelegramUsername } from "@pol/contract/svc/telegram";
import {
  ConnectionControl,
  GeneratedActions,
  GeneratedCard,
  GeneratedField,
  GeneratedReceipt,
  SecretControl,
} from "@pol/ui-kit/generative";
import { type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { DemosBot, DemosImChannel, DemosSnapshot } from "../model.ts";
import type { GuideInput, GuideTurn, ReviewInput } from "../telegram.ts";
import { AppBadge, TELEGRAM_APP_ID } from "./app-badge.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { personalTelegram } from "./mention-connections.tsx";
import { botTitleOf, type DemosFace, type DemosProps, type DemosTranslator } from "./shared.ts";
import "./telegram.css";

export type StartTelegram = (bot: string, step: "start" | "resume" | "configure") => void;
type DirectoryProps = {
  activeBot: DemosBot;
  bots: readonly DemosBot[];
  me: string;
  channels: readonly DemosImChannel[];
  mode: string;
  busy: boolean;
  t: DemosTranslator;
  refreshChannels: NonNullable<DemosFace["channels"]>;
  toggleChannel: NonNullable<DemosFace["toggleChannel"]>;
  onStart: StartTelegram;
  filterQuery?: string;
  refreshOnMount?: boolean;
};

function labelOf(bot: string, bots: readonly DemosBot[], t: DemosTranslator): string {
  const target = bots.find((b) => b.id === bot);
  return target ? botTitleOf(target, t) : bot;
}

export { labelOf as telegramBotLabelOf };

export function personalTelegramRows(
  activeBot: DemosBot,
  bots: readonly DemosBot[],
  me: string,
  channels: readonly DemosImChannel[],
): {
  readonly rows: readonly DemosImChannel[];
  readonly next: DemosBot | undefined;
} {
  const rows = channels.filter(
    (c) => c.platform === "telegram" && c.owner === me && c.bot !== "city" && bots.some((b) => b.scope === "self" && b.id === c.bot),
  );
  const available = bots.filter((b) => b.scope === "self" && !rows.some((c) => c.bot === b.id));
  const next = available.find((b) => b.id === activeBot.id);
  return { rows, next };
}

export function TelegramChannelSection({
  activeBot,
  bots,
  me,
  channels,
  mode,
  busy,
  t,
  refreshChannels,
  toggleChannel,
  onStart,
  filterQuery = "",
  refreshOnMount = true,
}: DirectoryProps): ReactNode {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (refreshOnMount && mode === "agent") void refreshChannels({ scope: "self" });
  }, [refreshOnMount, mode, refreshChannels]);
  const { rows, next } = personalTelegramRows(activeBot, bots, me, channels);
  const needle = filterQuery.trim().toLowerCase();
  const keywordMatch =
    !needle || `telegram ${t("Communication")} ${t("Messaging")} ${t("Message your Bot in Telegram")}`.toLowerCase().includes(needle);
  const visibleRows = keywordMatch
    ? rows
    : rows.filter((c) =>
        `${c.botUsername ?? ""} ${c.chatTitle ?? ""} ${c.linkedAccountLabel ?? ""} ${c.bot} ${labelOf(c.bot, bots, t)}`
          .toLowerCase()
          .includes(needle),
      );
  const showNext = Boolean(next) && (keywordMatch || (next ? botTitleOf(next, t).toLowerCase().includes(needle) : false));
  if (visibleRows.length === 0 && !showNext) return null;
  const disabled = busy || working || mode !== "agent";
  const toggle = async (c: DemosImChannel) => {
    setWorking(true);
    setError(false);
    try {
      const res = await toggleChannel({ platform: "telegram", scope: "self", bot: c.bot, enabled: !c.enabled });
      if (!res.ok) setError(true);
    } catch {
      setError(true);
    } finally {
      setWorking(false);
    }
  };
  return (
    <div className="dm-tg-group" data-im-platform="telegram" data-im-state={rows[0]?.status ?? "disconnected"}>
      {visibleRows.map((c) => {
        const botName = labelOf(c.bot, bots, t);
        return (
          <div key={c.owner + c.bot} data-bot={c.bot} data-status={c.status} className="dm-connector-card dm-tg-row">
            <span className="dm-drawer-glyph" aria-hidden="true">
              <AppBadge app={TELEGRAM_APP_ID} size="lg" />
            </span>
            <div className="dm-connector-copy">
              <span className="dm-work-title" dir="auto">
                Telegram · {botName}
              </span>
              <span className="dm-connector-desc" dir="auto">
                {[
                  c.botUsername && `@${c.botUsername}`,
                  c.chatTitle || c.linkedAccountLabel,
                  !c.enabled
                    ? t("Paused")
                    : c.status === "connected"
                      ? t("Connected")
                      : c.status === "error"
                        ? t("Needs Attention")
                        : t("Awaiting Start"),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            <div className="dm-connector-actions">
              <button
                className="dm-connect-subbtn"
                type="button"
                disabled={disabled || !c.enabled}
                onClick={() => onStart(c.bot, c.status === "connected" ? "configure" : "resume")}
              >
                {c.status === "connected" ? t("Configure") : t("Continue Setup")}
              </button>
              <button
                className="dm-connect-pill"
                type="button"
                role="switch"
                data-connected={c.enabled || undefined}
                aria-checked={c.enabled}
                aria-label={t("Telegram for {name}", { name: botName })}
                disabled={disabled}
                onClick={() => void toggle(c)}
              >
                {c.enabled ? t("Connected") : t("Connect")}
              </button>
            </div>
          </div>
        );
      })}
      {showNext && next ? (
        <div className="dm-connector-card dm-tg-row" data-bot={next.id}>
          <span className="dm-drawer-glyph" aria-hidden="true">
            <AppBadge app={TELEGRAM_APP_ID} size="lg" />
          </span>
          <div className="dm-connector-copy">
            <span className="dm-work-title">Telegram</span>
            <span className="dm-connector-desc" dir="auto">
              {mode !== "agent" ? t("Unavailable") : rows.length ? botTitleOf(next, t) : t("Message your Bot in Telegram")}
            </span>
          </div>
          <button type="button" className="dm-connect-pill" disabled={disabled} onClick={() => onStart(next.id, "start")}>
            {rows.length ? t("New Bot") : t("Connect")}
          </button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="dm-alert dm-connectors-span">
          {t("Couldn’t update channel. Try again.")}
        </p>
      ) : null}
    </div>
  );
}

function prompt(turn: GuideTurn, t: DemosTranslator, name: string) {
  switch (turn.step) {
    case "scope":
    case "mode":
      return t("Do you already have a token from @BotFather for {name}, or would you like to create a bot?", { name });
    case "prefs":
      return t("Would you like to connect more assistants or change when I notify you?");
    case "compose":
      return t("What would you like me to send?");
    case "cancel":
      return t("Canceled");
    case "recipient":
      return t("I can only send to the linked chat. Please specify that chat.");
    case "paused":
      return t("Turn Telegram back on in Connect Apps first.");
    case "missing":
      return t("Connect Telegram first.");
    default:
      return "";
  }
}

type Line = { user?: string; answer?: string; receipt?: string };
type Active = { turn: GuideTurn; id: number; retry?: boolean };
type GuideSource = { fromChat?: string; restart?: boolean; mention?: "setup" | "request" };
type GuideResult = boolean | "busy";
type ConnectInput = Parameters<NonNullable<DemosFace["connectChannel"]>>[0];
const explicit = /(?:telegram|\btg\b|电报)/i;
const command =
  /连接|绑定|配置|设置|创建|新建|接入|断开|解绑|给自己发|发到|发送|发给|发一条|发条|发个|发消息|发信息|推送|通知|只回复|仅回复|关联|令牌|token|settings|preferences|replies|connect|link|configure|set up|create|send|notify/i;

export function useTelegramGuide(snap: DemosSnapshot, props: DemosProps, openMain: (bot: string) => void) {
  const { t, guideChannel, confirmChannel, connectChannel, channels } = props;
  const main = snap.mainBot || snap.bots.find((b) => b.id === "pol")?.id || snap.bots[0]?.id || "pol";
  const [lines, setLines] = useState<(Line & { id: number })[]>([]);
  const [active, setActive] = useState<Active>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef<GuideSource | null>(null);
  const serial = useRef(0);
  const pending = useRef<{ bot: string; message: string } | undefined>(undefined);
  const restored = useRef(false);
  const lastTarget = useRef<string | undefined>(undefined);
  const current = active?.turn;
  const visible = snap.activeBot.id === main;
  const identity = JSON.stringify([snap.city, snap.me, main, snap.canManageCity]);
  const conversation = visible ? (snap.active?.job ?? "") : undefined;
  const session = useRef({ identity, conversation, revision: 0 });
  const fromChat = JSON.stringify([identity, snap.scope, snap.mode, snap.activeBot.id, snap.active?.job, snap.learning?.current]);
  useLayoutEffect(
    () => () => {
      if (lock.current?.fromChat !== fromChat) return;
      session.current.revision += 1;
      lock.current = null;
      setWorking(false);
    },
    [fromChat],
  );
  useLayoutEffect(() => {
    const prev = session.current;
    if (prev.identity === identity && conversation === undefined) return;
    const changed = prev.identity !== identity || (prev.conversation !== undefined && prev.conversation !== conversation);
    session.current = { identity, conversation, revision: prev.revision + Number(changed) };
    if (!changed) return;
    lock.current = null;
    pending.current = undefined;
    lastTarget.current = undefined;
    restored.current = false;
    setWorking(false);
    setError("");
    setActive(undefined);
    setLines([]);
  }, [identity, conversation]);
  const channel = snap.imChannels?.find((c) => c.bot === current?.bot && c.owner === snap.me);
  const feed = useRef<HTMLDivElement>(null);
  const append = (line: Line) => {
    const id = ++serial.current;
    setLines((old) => [...old.slice(-29), { ...line, id }]);
  };
  const name = (id: string) => labelOf(id, snap.bots, t);
  const focused = useRef(0);
  const failed = t("Couldn’t refresh Telegram. Open Connect Apps and try again.");
  const fail = (): GuideResult => {
    if (!visible && lock.current?.fromChat) props.toast(failed, true);
    else setError(failed);
    return "busy";
  };
  const run = async (work: () => Promise<GuideResult>, source: GuideSource = {}): Promise<GuideResult> => {
    if (lock.current) return "busy";
    const { revision } = session.current;
    lock.current = source;
    setWorking(true);
    if (visible || !source.fromChat) setError("");
    try {
      return await work();
    } catch {
      return session.current.revision === revision ? fail() : "busy";
    } finally {
      if (session.current.revision === revision) {
        setWorking(false);
        lock.current = null;
      }
    }
  };
  const ask = async (input: GuideInput, user?: string, retry?: GuideTurn): Promise<GuideResult> => {
    if (input.bot === "city" || !snap.bots.some((b) => b.scope === "self" && b.id === input.bot)) return fail();
    const { revision } = session.current;
    const report = input.bot ? props.cards?.telegram(input.bot) : undefined;
    const result = await guideChannel?.(input);
    if (session.current.revision !== revision) return "busy";
    if (!result?.ok || result.data.turn.bot !== input.bot) return fail();
    const { turn: reply } = result.data;
    const turn: GuideTurn = reply.step === "scope" ? { ...reply, step: "mode" } : reply;
    if (retry) {
      if (
        turn.card !== "form" ||
        !turn.ticket ||
        turn.ticket === retry.ticket ||
        turn.step !== retry.step ||
        turn.recipient !== retry.recipient
      ) {
        return fail();
      }
      const review =
        turn.step === "send"
          ? { ...turn, message: retry.message ?? "" }
          : {
              ...turn,
              notify: retry.notify ?? "review",
              inlineApproval: retry.inlineApproval ?? true,
              routedBots: (retry.routedBots ?? []).filter((id) => turn.targets?.includes(id)),
            };
      setActive({ turn: review, id: ++serial.current });
      return true;
    }
    if (turn.step === "cancel") report?.(current?.step ?? "connect", "cancelled");
    if (turn.step === "prefs" && input.step === "resume") report?.("connect", "succeeded");
    if (turn.step === "claim" || turn.step === "create" || turn.step === "token") report?.(turn.step, "selected");
    if (turn.step === "pass") {
      if (!visible) return false;
      if (!current?.card && current?.step === "prefs") setActive(undefined);
      lastTarget.current = undefined;
      return false;
    }
    if (lock.current?.restart) pending.current = undefined;
    if (!lock.current?.mention && (turn.step === "mode" || turn.step === "claim") && turn.message)
      pending.current = { bot: turn.bot, message: turn.message };
    if (turn.step === "cancel" || turn.step === "disconnect" || turn.step === "send" || pending.current?.bot !== turn.bot)
      pending.current = undefined;
    lastTarget.current = turn.step === "cancel" ? undefined : turn.bot;
    const answer = turn.step === "cancel" && current?.step === "claim" ? t("Continue in Connect Apps.") : prompt(turn, t, name(turn.bot));
    if (user || answer) append({ ...(user ? { user } : {}), ...(answer ? { answer } : {}) });
    if (turn.step === "claim" && input.bot === current?.bot && current.step === "create") {
      setActive({
        turn: { ...turn, username: current.username ?? "", display: current.display ?? "", occupied: current.occupied ?? [] },
        id: ++serial.current,
      });
      return true;
    }
    const ended = ["cancel", "missing", "paused", "recipient"].includes(turn.step);
    setActive(ended ? undefined : { turn, id: ++serial.current });
    if (lock.current?.mention === "request" && (ended || !turn.card)) return "busy";
    return true;
  };
  const start: StartTelegram = (bot, step) => {
    if (lock.current) return;
    openMain(main);
    if (step !== "resume" || bot !== pending.current?.bot) pending.current = undefined;
    setActive(undefined);
    const user =
      step === "configure"
        ? t("Configure Telegram for {name}", { name: name(bot) })
        : t("Connect Telegram for {name}", { name: name(bot) });
    void run(() => ask({ bot, step, text: step === "start" ? "Connect Telegram" : "Telegram" }, user));
  };
  const onTelegram = async (text: string, bound = false): Promise<GuideResult> => {
    if (bound) {
      if (
        !guideChannel ||
        snap.mode !== "agent" ||
        snap.scope !== "self" ||
        snap.activeBot.scope !== "self" ||
        !snap.canManageCity ||
        snap.cityClosed ||
        containsTelegramToken(text) ||
        text === "[redacted]"
      )
        return "busy";
      const bot = snap.activeBot.id;
      const setup = text === "Connect Telegram";
      const channel = personalTelegram(snap);
      if (!setup && (!channel?.enabled || channel.status !== "connected" || text.split("@Telegram").length !== 2)) {
        props.toast(t("Check the recipient and try again."), true);
        return "busy";
      }
      const body = text.replace("@Telegram", "").trim();
      const input: GuideInput = setup
        ? { bot, step: channel ? "resume" : "start", text }
        : !body
          ? { bot, step: "configure", text: "Telegram" }
          : command.test(body)
            ? { bot, text: text.replace("@Telegram", "Telegram") }
            : { bot, step: "compose", text: body };
      const { revision } = session.current;
      const user = setup ? t("Connect Telegram for {name}", { name: name(bot) }) : text;
      const handled = await run(() => ask(input, user), { fromChat, restart: true, mention: setup ? "setup" : "request" });
      if (session.current.revision !== revision) return "busy";
      if (!visible && handled === true) {
        setError("");
        openMain(main);
      }
      if (handled === false) props.toast(t("Check the recipient and try again."), true);
      return handled;
    }
    const secret = text === "[redacted]";
    const previous = visible ? current : undefined;
    if (!secret && !(explicit.test(text) && command.test(text)) && !previous) return false;
    if (!guideChannel || snap.mode !== "agent") return false;
    if (lock.current) return "busy" as const;
    const operation = text.split(/[:：]/, 1)[0] ?? "";
    const sending = /发到|发送|发给|发一?条|发个?消息|推送一条|send/i.test(operation);
    const intent = !secret && explicit.test(operation) && previous?.step !== "compose";
    const prefix = sending ? (operation.split(/发到|发送|发给|发一?条|发个?消息|推送一条|send/i, 1)[0] ?? "") : operation;
    const mentioned = intent
      ? snap.bots.filter((b) => b.scope === "self" && b.name && prefix.toLowerCase().includes(b.name.toLowerCase()))
      : [];
    if (mentioned.length > 1) {
      const message = t("Name one Bot to use with Telegram.");
      if (visible) setError(message);
      else props.toast(message, true);
      return "busy" as const;
    }
    const restart = intent && !sending && /连接|接入|\bconnect\b/i.test(text) && !/断开|取消|重连/.test(text);
    const recent =
      visible && !restart && !secret && (sending || /断开|解绑|配置|设置|disconnect|configure/i.test(operation)) && lastTarget.current;
    const target = mentioned[0]?.id || (!restart && previous?.bot) || recent || snap.activeBot.id;
    const { revision } = session.current;
    const input: GuideInput = {
      bot: target,
      text,
      ...(!restart && previous && previous.bot === target
        ? { step: previous.step, username: previous.username ?? "", display: previous.display ?? "", occupied: previous.occupied ?? [] }
        : {}),
    };
    const handled = await run(() => ask(input, secret ? t("[Plaintext token removed]") : text), { fromChat, restart });
    if (session.current.revision !== revision) return "busy" as const;
    if (!visible && handled === true) {
      setError("");
      openMain(main);
    }
    return handled;
  };
  const connect = async (input: ConnectInput) => {
    await run(async () => {
      const { revision } = session.current;
      const report = input.bot ? props.cards?.telegram(input.bot) : undefined;
      report?.("connect", "confirmed");
      const result = await connectChannel?.(input);
      if (session.current.revision !== revision) return true;
      if (!result?.ok) {
        if (input.bot) report?.("connect", "failed");
        setError(result ? result.error.messageKey : failed);
        return true;
      }
      if (input.mode === "token") append({ receipt: t("Token saved securely") });
      setActive(undefined);
      return ask({ bot: result.data.channel.bot, step: "resume", text: "Telegram" });
    });
  };
  const confirm = (input: ReviewInput) =>
    run(async () => {
      if (!active || active.turn.ticket !== input.ticket || active.turn.bot !== input.bot || active.turn.step !== input.step) return true;
      if (active.retry) {
        const request =
          input.step === "send"
            ? { bot: input.bot, text: `Send Telegram: ${input.message}` }
            : { bot: input.bot, text: "Telegram", step: "configure" };
        return ask(request, undefined, active.turn);
      }
      const { revision } = session.current;
      const report = input.bot ? props.cards?.telegram(input.bot) : undefined;
      report?.(input.step, "confirmed");
      const result = await confirmChannel?.(input);
      if (session.current.revision !== revision) return true;
      const status = result?.ok ? result.data.status : "failed";
      report?.(input.step, status === "uncertain" ? "uncertain" : status === "failed" ? "failed" : "succeeded");
      if (status === "failed" && (input.step === "send" || input.step === "edit")) {
        setActive({ ...active, retry: true });
        setError(
          input.step === "send"
            ? t("Couldn’t confirm delivery. Check Telegram before sending again.")
            : t("Couldn’t update channel. Try again."),
        );
        return true;
      }
      setActive(undefined);
      if (status === "disconnected") lastTarget.current = undefined;
      if (status === "saved" && input.step === "edit") append({ receipt: t("Telegram settings saved") });
      else if (status === "confirmed" && input.step === "send") append({ receipt: t("Message sent") });
      else if (status === "disconnected" && input.step === "disconnect") append({ receipt: t("Telegram disconnected") });
      else setError(status === "uncertain" ? t("Delivery is unconfirmed. Check Telegram before trying again.") : failed);
      return true;
    });
  const resume = useEffectEvent((bot: string) => {
    void run(() => ask({ bot, step: "resume", text: "Telegram" }));
  });
  useEffect(() => {
    if (restored.current || !visible || !snap.ready || snap.mode !== "agent" || !guideChannel || working || active || lines.length || error)
      return;
    const waiting = snap.imChannels?.filter(
      (c) =>
        c.owner === snap.me &&
        c.enabled &&
        c.status === "pending_claim" &&
        c.claimExpiresAt &&
        c.claimExpiresAt > Date.now() &&
        snap.bots.some((b) => b.scope === "self" && b.id === c.bot),
    );
    if (waiting?.length !== 1 || !waiting[0]) return;
    restored.current = true;
    resume(waiting[0].bot);
  }, [visible, snap.ready, snap.mode, snap.me, snap.bots, snap.imChannels, guideChannel, working, active, lines.length, error]);
  useEffect(() => {
    if (!visible || !channels || current?.step !== "claim" || !channel?.enabled || channel.status !== "pending_claim") return;
    let polling = false;
    let stopped = false;
    const refresh = async () => {
      if (polling || document.hidden || lock.current || (channel.claimExpiresAt && channel.claimExpiresAt <= Date.now())) return;
      polling = true;
      try {
        await channels({ scope: "self" });
      } catch {
        if (!stopped) setError(failed);
      } finally {
        polling = false;
      }
    };
    const timer = setInterval(refresh, 4000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [visible, channels, current?.step, channel?.enabled, channel?.status, channel?.claimExpiresAt, failed]);
  const paired = useEffectEvent((bot: string) => {
    void run(async () => {
      setActive(undefined);
      props.cards?.telegram(bot)("connect", "succeeded");
      append({ receipt: t("Telegram connected to {name}", { name: name(bot) }) });
      const draft = pending.current;
      if (draft?.bot === bot) return ask({ bot, text: `Send Telegram: ${draft.message}` });
      return ask({ bot, text: "Telegram", step: "paired" });
    });
  });
  useEffect(() => {
    if (current?.step === "claim" && channel?.status === "connected" && visible && !working) paired(current.bot);
  }, [current, channel?.status, visible, working]);
  useLayoutEffect(() => {
    if (!visible || !(lines.length || active?.id || error)) return;
    const scroller = feed.current?.closest(".dm-chat-scroll");
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [lines, active?.id, visible, error]);
  useEffect(() => {
    if (!visible || working || !active || focused.current === active.id || !feed.current) return;
    const focus = document.activeElement;
    if (focus && focus !== document.body && !feed.current.contains(focus) && !focus.closest(".dm-capsule-input,.dm-send-btn")) return;
    const field =
      active.turn.step === "token"
        ? feed.current.querySelector<HTMLInputElement>('input[type="password"]')
        : feed.current.closest(".dm-stage")?.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
    if (field && !field.disabled) {
      focused.current = active.id;
      field.focus({ preventScroll: true });
    }
  }, [visible, working, active]);
  const node =
    visible && (working || lines.length || error || current) ? (
      <div ref={feed} className="dm-tg-chat" data-im-step={current?.step} aria-busy={working}>
        {lines.map((line) => (
          <div key={line.id} className="dm-tg-line">
            {line.user ? (
              <div className="dm-user-wrap">
                <div className="dm-user-pill" dir="auto">
                  {line.user}
                </div>
              </div>
            ) : null}
            {line.answer ? (
              <div className="dm-bot-bubble" dir="auto">
                {line.answer}
              </div>
            ) : null}
            {line.receipt ? <GeneratedReceipt className="dm-tg-receipt">✓ {line.receipt}</GeneratedReceipt> : null}
          </div>
        ))}
        {current?.step === "mode" ? (
          <GeneratedActions>
            {(
              [
                ["Cancel", t("Cancel")],
                ["Create a Telegram Bot", t("Create a Telegram Bot")],
                ["I have a token", t("I have a token")],
              ] as const
            ).map(([text, label]) => (
              <button
                type="button"
                key={text}
                className="dm-pill-btn"
                disabled={working || snap.busy || snap.cityClosed}
                onClick={() => void run(() => ask({ bot: current.bot, step: "mode", text }, label))}
              >
                {label}
              </button>
            ))}
          </GeneratedActions>
        ) : null}
        {current?.card && active ? (
          <TelegramCard
            key={active.id}
            turn={current}
            channel={channel}
            snap={snap}
            t={t}
            busy={working || snap.busy || snap.cityClosed}
            retry={!!active.retry}
            connect={connect}
            confirm={confirm}
            refresh={() =>
              void run(async () => {
                await channels?.({ scope: "self" });
                return true;
              })
            }
            reply={(text, label) =>
              void run(() =>
                ask(
                  {
                    bot: current.bot,
                    step: current.step,
                    text,
                    username: current.username ?? "",
                    display: current.display ?? "",
                    occupied: current.occupied ?? [],
                  },
                  label,
                ),
              )
            }
            patch={(patch) => {
              props.cards?.telegram(current.bot)(current.step, "edited");
              setActive((prev) => (prev?.id === active.id ? { ...prev, turn: { ...prev.turn, ...patch } } : prev));
            }}
          />
        ) : null}
        {error ? (
          <div className="dm-alert" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    ) : null;
  return { node, start, onTelegram };
}

interface CardProps {
  turn: GuideTurn;
  channel: DemosImChannel | undefined;
  snap: DemosSnapshot;
  busy: boolean;
  retry: boolean;
  t: DemosTranslator;
  connect: (input: ConnectInput) => Promise<void>;
  confirm: (input: ReviewInput) => Promise<GuideResult>;
  refresh: () => void;
  reply: (text: string, label: string) => void;
  patch: (change: Partial<GuideTurn>) => void;
}

function TelegramCard({ turn, channel, snap, t, busy, retry, connect, confirm, refresh, reply, patch }: CardProps) {
  const [now, setNow] = useState(Date.now);
  const notify = turn.notify ?? "review";
  const inline = turn.inlineApproval ?? true;
  const routed = turn.routedBots ?? [];
  const message = turn.message ?? "";
  const name = labelOf(turn.bot, snap.bots, t);
  const target = { platform: "telegram", bot: turn.bot, scope: "self" } as const;
  const disabled = busy || (!!channel && !channel.enabled);
  const expires = channel?.claimExpiresAt;
  useEffect(() => {
    if (turn.step !== "claim" || !expires) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, expires - Date.now() + 5));
    return () => clearTimeout(timer);
  }, [turn.step, expires]);
  const username = turn.username ?? "";
  const display = turn.display ?? "";
  const managed = !!snap.managedTelegramBotUsername && /^[a-z\d_]{2,29}bot$/i.test(snap.managedTelegramBotUsername);
  const occupied = turn.occupied?.includes(username);
  const invalidName = !validTelegramUsername(username);
  const validDisplay = display.trim().length > 0 && [...display.trim()].length <= 64;
  const url = channel?.claimUrl || channel?.managedCreateUrl;
  const link =
    url && /^https:\/\/t\.me\/(?:[a-z0-9_]+bot\?start=claim_[\w-]+|newbot\/[a-z0-9_]+bot\/[a-z0-9_]+_bot\?name=.+)$/i.test(url)
      ? url
      : undefined;
  const failed = retry || channel?.status === "error";
  const expired = !link || (expires !== undefined && now >= expires);
  const ticket = turn.ticket ?? "";
  const cancel = (
    <button
      className="dm-pill-btn"
      type="button"
      disabled={busy}
      onClick={() => reply("Cancel", turn.step === "claim" ? t("Not Now") : t("Cancel"))}
    >
      {turn.step === "claim" ? t("Not Now") : t("Cancel")}
    </button>
  );
  const title =
    turn.step === "token"
      ? t("Save Telegram Token")
      : turn.step === "create"
        ? t("Create a Telegram Bot")
        : turn.step === "claim"
          ? t("Link Telegram")
          : turn.step === "edit"
            ? t("Telegram Settings")
            : turn.step === "send"
              ? t("Review Message")
              : t("Disconnect Telegram?");
  return (
    <GeneratedCard
      kind={
        turn.card === "tg_claim"
          ? "handoff"
          : turn.step === "disconnect" || turn.step === "send"
            ? "approval"
            : turn.card === "secret_input"
              ? "secret_input"
              : "form"
      }
      state={busy ? "working" : failed ? "failed" : turn.step === "claim" && expired ? "expired" : "pending"}
      className="dm-tg-card"
      data-card={turn.card}
      aria-label={title}
    >
      <ConnectionControl
        title={title}
        status={[name, channel?.botUsername && `@${channel.botUsername}`, turn.recipient].filter(Boolean).join(" · ")}
        icon={<DrawerIcon icon="telegram" />}
        peer={
          turn.step === "claim" ? (
            <BotAvatar bot={snap.bots.find((b) => b.id === turn.bot) ?? snap.activeBot} className="dm-tg-peer" />
          ) : null
        }
        state={busy ? "working" : failed ? "failed" : "pending"}
      />
      {turn.card === "secret_input" && turn.step === "token" ? (
        <>
          <p>{t("Paste the token from @BotFather here. It stays out of chat and the model.")}</p>
          <SecretControl
            label={t("Telegram Bot token")}
            disabled={disabled}
            invalidMessage={t("Enter a valid Telegram bot token.")}
            validate={(value) => /^\d{5,20}:[a-zA-Z0-9_-]{20,}$/.test(value) && value.length <= 256}
            submit={(token) => connect({ ...target, mode: "token", token })}
          >
            <GeneratedActions>
              {cancel}
              <button type="submit" data-generated-primary="" disabled={disabled}>
                {t("Save Token")}
              </button>
            </GeneratedActions>
          </SecretControl>
        </>
      ) : null}
      {turn.card === "tg_claim" && turn.step === "create" ? (
        <>
          <GeneratedField
            field={{ type: "text", label: t("Display name"), maxLength: 128, disabled }}
            value={display}
            invalid={!validDisplay}
            onChange={(v) => {
              if (typeof v === "string" && !containsTelegramToken(v)) patch({ display: v });
            }}
          />
          <GeneratedField
            field={{ type: "text", label: t("Username"), prefix: "@", maxLength: 64, disabled }}
            value={username}
            invalid={!!occupied || invalidName}
            action={
              <button type="button" disabled={disabled} onClick={() => reply("Try Another", t("Try Another"))}>
                {t("Try Another")}
              </button>
            }
            onChange={(v) => {
              const value = String(v).trim().replace(/^@/, "").toLowerCase();
              if (!containsTelegramToken(value)) patch({ username: value });
            }}
          />
          <p className="dm-tg-hint" aria-live="polite">
            {!validDisplay
              ? t("Use a bot name of up to 64 characters.")
              : occupied
                ? t("Choose another Telegram bot username.")
                : invalidName
                  ? t("Use 5–32 lowercase letters, numbers or underscores. Start with a letter and end with _bot.")
                  : t("Telegram will check availability when you create the bot.")}
          </p>
          {managed ? null : <p>{t("Send /newbot to @BotFather. Use the name and username above, then return here to save your token.")}</p>}
          <GeneratedActions>
            {cancel}
            {managed ? (
              <button
                type="button"
                data-generated-primary=""
                disabled={disabled || invalidName || occupied || !validDisplay}
                onClick={() => void connect({ ...target, mode: "managed", username, botLabel: display.trim() })}
              >
                {t("Prepare Link")}
              </button>
            ) : (
              <a
                data-generated-primary=""
                target="_blank"
                rel="noopener noreferrer"
                aria-disabled={disabled || invalidName || !!occupied || !validDisplay}
                href={disabled || invalidName || occupied || !validDisplay ? undefined : "https://t.me/BotFather"}
              >
                {t("Open @BotFather")}
              </a>
            )}
            <button type="button" className="dm-pill-btn" disabled={disabled} onClick={() => reply("I have a token", t("I have a token"))}>
              {t("I have a token")}
            </button>
          </GeneratedActions>
        </>
      ) : null}
      {turn.card === "tg_claim" && turn.step === "claim" ? (
        <>
          <p>
            {failed
              ? t("Couldn’t finish setup. Start again.")
              : expired
                ? t("This link has expired. Request a new one.")
                : channel?.claimUrl
                  ? t("Open Telegram and tap Start to verify your account.")
                  : t("Confirm creation in Telegram, then return here to link your account.")}
          </p>
          <GeneratedActions>
            {cancel}
            {expired ? (
              <button
                data-generated-primary=""
                type="button"
                disabled={disabled}
                onClick={() =>
                  channel?.botUsername
                    ? void connect({ ...target, mode: "reclaim" })
                    : reply("Create a Telegram Bot", t("Create a Telegram Bot"))
                }
              >
                {failed ? t("Try Again") : t("Refresh Link")}
              </button>
            ) : (
              <a
                data-generated-primary=""
                href={disabled ? undefined : link}
                aria-disabled={disabled}
                rel="noopener noreferrer"
                target="_blank"
              >
                {channel?.claimUrl ? t("Open Telegram") : t("Create in Telegram")}
              </a>
            )}
            {!expired && (
              <button type="button" disabled={disabled} onClick={refresh}>
                {t("Check Connection")}
              </button>
            )}
            {channel?.managedCreateUrl ? (
              <button type="button" className="dm-pill-btn" disabled={disabled} onClick={() => reply("Try Another", t("Try Another"))}>
                {t("Try Another")}
              </button>
            ) : null}
          </GeneratedActions>
        </>
      ) : null}
      {turn.card === "form" && turn.step === "edit" ? (
        <>
          {turn.fields?.map((field) => {
            if (field === "notify")
              return (
                <GeneratedField
                  key={field}
                  field={{
                    type: "select",
                    label: t("Notify me"),
                    required: true,
                    disabled,
                    options: [
                      { value: "review", label: t("When approval is needed") },
                      { value: "all", label: t("All updates") },
                      { value: "reply", label: t("Replies only") },
                    ],
                  }}
                  value={notify}
                  onChange={(v) => patch({ notify: v === "reply" ? "reply" : v === "all" ? "all" : "review" })}
                />
              );
            if (field === "inlineApproval")
              return (
                <GeneratedField
                  key={field}
                  field={{ type: "boolean", label: t("Approve in Telegram"), disabled: disabled || notify === "reply" }}
                  value={notify !== "reply" && inline}
                  onChange={(v) => patch({ inlineApproval: v === true })}
                />
              );
            return snap.bots
              .filter((b) => b.scope === "self" && b.id !== turn.bot && turn.targets?.includes(b.id))
              .map((b) => (
                <GeneratedField
                  key={b.id}
                  field={{
                    type: "boolean",
                    label: t("Include updates from {name}", { name: botTitleOf(b, t) }),
                    disabled: disabled || notify === "reply",
                  }}
                  value={notify !== "reply" && routed.includes(b.id)}
                  onChange={(v) => patch({ routedBots: v ? [...routed, b.id] : routed.filter((id) => id !== b.id) })}
                />
              ));
          })}
          <GeneratedActions>
            {cancel}
            <button
              data-generated-primary=""
              type="button"
              disabled={disabled || !ticket || !turn.fields?.length}
              onClick={() =>
                void confirm({
                  bot: turn.bot,
                  step: "edit",
                  ticket,
                  notify,
                  inlineApproval: notify !== "reply" && inline,
                  routedBots: notify === "reply" ? [] : routed,
                })
              }
            >
              {retry ? t("Try Again") : t("Save")}
            </button>
            <button
              className="dm-pill-btn dm-tg-danger"
              type="button"
              disabled={busy}
              onClick={() => reply("Disconnect Telegram", t("Disconnect Telegram"))}
            >
              {t("Disconnect")}
            </button>
          </GeneratedActions>
        </>
      ) : null}
      {turn.card === "form" && turn.step === "send" ? (
        <>
          <GeneratedField
            field={{ type: "textarea", label: t("Message"), disabled, maxLength: 4096 }}
            value={message}
            onChange={(v) => {
              if (typeof v === "string" && !containsTelegramToken(v)) patch({ message: v });
            }}
          />
          <GeneratedActions>
            {cancel}
            <button
              data-generated-primary=""
              type="button"
              disabled={disabled || !ticket || !message.trim() || channel?.status !== "connected"}
              onClick={() => void confirm({ bot: turn.bot, step: "send", ticket, message })}
            >
              {retry ? t("Try Again") : t("Send to Telegram")}
            </button>
          </GeneratedActions>
        </>
      ) : null}
      {turn.card === "form" && turn.step === "disconnect" ? (
        <>
          <p>{t("This removes the saved token and stops messages for {name}.", { name })}</p>
          <GeneratedActions>
            {cancel}
            <button
              type="button"
              data-danger=""
              disabled={busy || !ticket}
              onClick={() => void confirm({ bot: turn.bot, step: "disconnect", ticket })}
            >
              {t("Disconnect")}
            </button>
          </GeneratedActions>
        </>
      ) : null}
    </GeneratedCard>
  );
}
