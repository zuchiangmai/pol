import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type GroupChat, type GroupCommand, validGroup } from "../group-chat.ts";
import type { Binding } from "../mention-bindings.ts";
import type { DemosAttachment, DemosBot } from "../model.ts";
import { AttachmentThumbnail, readBrowserFileAttachment, useAttachmentInput } from "./attachment-input.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { BotAvatarStack, buildMentionEntityMap, renderTextWithMentions } from "./mention-capsule.tsx";
import { botMentions, useMentions } from "./mentions.tsx";
import { botTitleOf, type DemosTranslator, formatGroupBotCount } from "./shared.ts";
import "./group-chat.css";

type RoomProps = {
  draft?: {
    text: string;
    bindings: readonly Binding[];
    edit: (text: string, bindings: Binding[]) => void;
    sent: () => void;
  };
  bots: readonly DemosBot[];
  t: DemosTranslator;
  change: GroupCommand;
  open: (id: string) => void;
  room?: GroupChat | undefined;
  locked: boolean;
};
export function GroupList({
  rooms,
  bots = [],
  open,
  t,
  locked,
}: {
  readonly rooms: readonly GroupChat[];
  readonly bots?: readonly DemosBot[] | undefined;
  readonly open: RoomProps["open"];
  readonly t: DemosTranslator;
  readonly locked: boolean;
}): ReactNode {
  return (
    <div className="dm-groups">
      <button type="button" disabled={locked} onClick={() => open("")}>
        ＋ {t("New Group Chat")}
      </button>
      {rooms.map((g) => {
        const roomMembers = g.members.flatMap((m) => bots.filter((b) => b.scope === "self" && b.id === m.bot));
        return (
          <button type="button" key={g.id} onClick={() => open(g.id)}>
            <BotAvatarStack bots={roomMembers} />
            <span className="dm-group-list-title" dir="auto">
              {g.title}
            </span>
            <small className="dm-group-list-meta">
              {g.status === "working" ? t("Working…") : formatGroupBotCount(g.members.length, t)}
            </small>
          </button>
        );
      })}
    </div>
  );
}
function Members({ bots, room, t, change, open, close, locked }: RoomProps & { close: () => void }) {
  const [ids, setIds] = useState(() => room?.members.map((m) => m.bot).filter((id) => bots.some((b) => b.id === id)) ?? []);
  const [title, setTitle] = useState(room?.title ?? "");
  const [failed, setFailed] = useState(false);
  const [remove, setRemove] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [saving, setSaving] = useState(false);
  const names = bots
    .filter((b) => ids.includes(b.id))
    .map((b) => botTitleOf(b, t))
    .join(", ")
    .slice(0, 80);
  return (
    <form
      className="dm-members"
      onSubmit={async (e) => {
        e.preventDefault();
        if (locked || saving || !validGroup(ids, bots)) return;
        if (containsTelegramToken(title.trim() || names)) return setBlocked(true);
        setSaving(true);
        const id = await change({ type: "save", ...(room ? { id: room.id } : {}), members: ids, title: title.trim() || names });
        setSaving(false);
        if (!id) setFailed(true);
        else open(id);
      }}
    >
      <div className="dm-group-row">
        <button type="button" onClick={close}>
          {t("Cancel")}
        </button>
        <strong>{room ? t("Edit Group") : t("New Group Chat")}</strong>
        <button type="submit" disabled={locked || saving || !validGroup(ids, bots)}>
          {room ? t("Save") : t("Create")}
        </button>
      </div>
      <input
        maxLength={80}
        value={title}
        aria-label={t("Group Name")}
        placeholder={names || t("Group Name")}
        onChange={(e) => {
          if (containsTelegramToken(e.target.value)) return setBlocked(true);
          setBlocked(false);
          setTitle(e.target.value);
        }}
      />
      {blocked && <p role="alert">{t("Use Connect Apps to enter your Telegram token.")}</p>}
      <div className="dm-group-row">
        <span>{t("Choose 2–6 Bots")}</span>
        <small>{ids.length} / 6</small>
      </div>
      {bots.map((b) => (
        <label key={b.id}>
          <BotAvatar bot={b} />
          <span>{botTitleOf(b, t)}</span>
          <input
            type="checkbox"
            checked={ids.includes(b.id)}
            disabled={!ids.includes(b.id) && ids.length === 6}
            onChange={(e) => setIds(e.target.checked ? [...ids, b.id] : ids.filter((id) => id !== b.id))}
          />
        </label>
      ))}
      {room && (
        <button
          type="button"
          disabled={locked || saving}
          onClick={async () => {
            if (!remove) return setRemove(true);
            if (await change({ type: "remove", id: room.id })) open("exit");
            else setFailed(true);
          }}
        >
          {remove ? t("Confirm Delete") : t("Delete Group")}
        </button>
      )}
      {failed && <p role="alert">{t("Couldn’t save changes. Try again.")}</p>}
    </form>
  );
}

export function GroupStage(props: RoomProps): ReactNode {
  const { room, bots, t, open, change, locked } = props;
  const [editing, setEditing] = useState(false);
  const [local, setLocal] = useState<{ text: string; bindings: Binding[] }>({ text: "", bindings: [] });
  const { text, bindings } = props.draft ?? local;
  const [reply, setReply] = useState("");
  const [file, setFile] = useState<DemosAttachment>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const tokenWarning = t("Use Connect Apps to enter your Telegram token.");
  const attach = async (files: File[]) => {
    const [next] = files;
    if (!next || busy || locked) return;
    if (containsTelegramToken(next.name)) return setError(tokenWarning);
    if (file || files.length > 1) return setError(t("Attach one file at a time."));
    if (next.size > 1_000_000) return setError(t("Choose a file under 1 MB."));
    setBusy(true);
    const result = await readBrowserFileAttachment(next).catch(() => undefined);
    setBusy(false);
    if (!result?.ok)
      return setError(
        !next.size
          ? t("{name} is empty. Choose another file.", { name: next.name })
          : t("Couldn’t attach {name}. Choose a smaller file.", { name: next.name }),
      );
    if (containsTelegramToken(result.attachment.text ?? "")) return setError(tokenWarning);
    setFile(result.attachment);
    setError("");
  };
  const { drop, onPaste } = useAttachmentInput(attach, busy || locked);
  const last = room?.messages.at(-1)?.id;
  useEffect(() => {
    if (last && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [last]);
  const members = bots.filter((b) => b.scope === "self" && room?.members.some((m) => m.bot === b.id));
  const mentionEntities = useMemo(() => buildMentionEntityMap({ bots: members, groups: room ? [room] : [], t }), [members, room, t]);
  const mentions = useMentions({
    input,
    value: text,
    t,
    items: () => (locked || busy || !room || editing ? [] : botMentions(members, t)),
    bindings,
    change: (draft, links) => {
      if (props.draft) props.draft.edit(draft, links);
      else setLocal({ text: draft, bindings: links });
      setError("");
    },
  });
  if (!room || editing)
    return (
      <main className="dm-stage dm-room">
        <Members
          {...props}
          open={(id) => {
            setEditing(false);
            setReply("");
            open(id);
          }}
          close={() => (room ? setEditing(false) : open("exit"))}
        />
      </main>
    );
  const missing = members.length !== room.members.length;
  const active = room.status === "working";
  const quoted = room.messages.find((m) => m.id === reply);
  const message = text.trim() || (file ? t("Review the attachment.") : "");
  const send = async () => {
    if (!message || busy || locked || missing) return;
    if (containsTelegramToken(message)) return setError(tokenWarning);
    const botIds = [...new Set(bindings.map((b) => b.id))];
    const recipient = botIds.length > 1 ? botIds : botIds[0];
    if (bindings.some((b) => !members.some((m) => m.id === b.id && botTitleOf(m, t) === b.name)))
      return setError(t("Check the recipient and try again."));
    setBusy(true);
    const ok = await change({
      id: room.id,
      type: "send",
      text: message,
      ...(recipient ? { target: recipient } : {}),
      ...(quoted ? { reply } : {}),
      ...(file ? { file } : {}),
    }).catch(() => undefined);
    setBusy(false);
    if (!ok) return setError(t("Check the recipient and try again."));
    if (props.draft) props.draft.sent();
    else setLocal((current) => (current === local ? { text: "", bindings: [] } : current));
    if (input.current && input.current.value === text) input.current.style.height = "auto";
    setReply("");
    setFile(undefined);
    setError("");
  };
  return (
    <main className="dm-stage dm-room" {...drop}>
      <div className="dm-room-log" ref={list}>
        <div className="dm-room-thread">
          <div className="dm-group-row dm-room-tools">
            <div className="dm-group-people">
              {members.map((b) => (
                <button
                  type="button"
                  key={b.id}
                  disabled={locked || busy}
                  aria-pressed={bindings.some((item) => item.id === b.id)}
                  onClick={() => mentions.toggleBot(b)}
                >
                  <BotAvatar bot={b} />
                  {botTitleOf(b, t)}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setEditing(true)}>
              {t("Edit Group")}
            </button>
          </div>
          {missing && <p role="alert">{t("Update the group to continue.")}</p>}
          {room.messages.map((m) => {
            const bot = members.find((b) => b.id === m.author);
            const ref = room.messages.find((entry) => entry.id === m.reply);
            return (
              <article key={m.id} data-human={!m.author}>
                <header>
                  {bot && <BotAvatar bot={bot} />}
                  <strong>{bot ? botTitleOf(bot, t) : m.name || t("You")}</strong>
                  <button
                    type="button"
                    onClick={() => {
                      setReply(m.id);
                      input.current?.focus();
                    }}
                  >
                    {t("Reply")}
                  </button>
                </header>
                {ref && <blockquote>{renderTextWithMentions(ref.text.slice(0, 180), mentionEntities, `${m.id}-ref`)}</blockquote>}
                {m.file && <small>{m.file.name}</small>}
                <div>{renderTextWithMentions(m.text, mentionEntities, m.id)}</div>
              </article>
            );
          })}
          {active && (
            <p role="status">
              {members.find((b) => b.id === room.speaker)?.name} · {t("Working…")}
            </p>
          )}
          {!active && room.status !== "ready" && (
            <div className="dm-group-row">
              <span>
                {room.status === "limit" ? t("Six replies reached.") : room.status === "stopped" ? t("Stopped") : t("Couldn’t finish.")}
              </span>
              <button
                type="button"
                disabled={locked || missing}
                onClick={() => void change({ type: "continue", id: room.id, text: t("Continue") })}
              >
                {t("Continue")}
              </button>
            </div>
          )}
        </div>
      </div>
      <form
        className="dm-room-compose"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {mentions.popup}
        {error && <div role="alert">{error}</div>}
        {quoted && (
          <button type="button" onClick={() => setReply("")}>
            {quoted.text.slice(0, 64)} ×
          </button>
        )}
        {file && (
          <button
            type="button"
            aria-label={t("Remove")}
            disabled={busy}
            onClick={() => {
              setFile(undefined);
              setError("");
            }}
          >
            <AttachmentThumbnail attachment={file} />
            {file.name} ×
          </button>
        )}
        <div className="dm-group-row">
          <input
            type="file"
            hidden
            ref={upload}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void attach(files);
            }}
          />
          <button
            type="button"
            className="dm-room-attach"
            aria-label={t("Attach File")}
            disabled={busy || locked || !!file}
            onClick={() => upload.current?.click()}
          >
            ＋
          </button>
          <div className="dm-mention-field">
            {mentions.highlights}
            <textarea
              aria-label={t("Message group")}
              ref={input}
              {...mentions.attrs}
              rows={1}
              placeholder={t("Message group")}
              value={text}
              maxLength={8000}
              onPaste={(e) => {
                if (containsTelegramToken(e.clipboardData?.getData?.("text/plain") ?? "")) {
                  e.preventDefault();
                  e.stopPropagation();
                  setError(tokenWarning);
                } else onPaste(e);
              }}
              onChange={(e) => {
                if (containsTelegramToken(e.target.value)) return setError(tokenWarning);
                if (error === tokenWarning) setError("");
                mentions.edit(e.currentTarget);
                e.currentTarget.style.height = "auto";
                e.currentTarget.style.height = `${Math.min(132, Math.max(36, e.currentTarget.scrollHeight))}px`;
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229 || mentions.keyDown(e)) return;
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
          </div>
          {active && (
            <button type="button" onClick={() => void change({ type: "stop", id: room.id })}>
              {t("Stop")}
            </button>
          )}
          {(!active || message) && (
            <button type="submit" aria-label={t("Send")} disabled={!message || busy || locked || missing}>
              <svg
                width="20"
                height="20"
                viewBox="0 0 20 20"
                stroke="currentColor"
                strokeWidth="1.8"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10 16V4M5 9l5-5 5 5" />
              </svg>
            </button>
          )}
        </div>
      </form>
    </main>
  );
}
