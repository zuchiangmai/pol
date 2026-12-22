import { draftSchedule, recapDelay } from "@pol/app-kit";
import { type KeyboardEvent, type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { type Binding, editedBindings, mentionStart } from "../mention-bindings.ts";
import type { DemosBot, DemosSnapshot } from "../model.ts";
import { AppBadge, type ShellAppLike } from "./app-badge.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { applicationMentions } from "./mention-connections.tsx";
import { botTitleOf, type DemosTranslator, formatGroupBotCount, formatRoutineSubtitle } from "./shared.ts";
import "./mentions.css";

type Mention = { readonly id: string; readonly name: string } & (
  | { readonly kind: "bot"; readonly bot: DemosBot }
  | { readonly kind: "group"; readonly count: number }
  | { readonly kind: "routine"; readonly subtitle: string }
  | { readonly kind: "new" }
  | {
      readonly kind: "app";
      readonly status: string;
      readonly icon?: string | undefined;
      readonly color?: string | undefined;
    }
);

export function botMentions(bots: readonly DemosBot[], t: DemosTranslator): Mention[] {
  return bots.filter((b) => b.scope === "self").map((bot) => ({ kind: "bot", id: bot.id, name: botTitleOf(bot, t), bot }));
}

export function chatMentions(
  snap: DemosSnapshot,
  t: DemosTranslator,
  groups: boolean,
  telegram = false,
  shellApps?: readonly ShellAppLike[],
): Mention[] {
  if (snap.scope !== "self" || snap.activeBot.scope !== "self" || !snap.canManageCity || snap.cityClosed) return [];
  const choices = botMentions(
    snap.bots.filter((b) => b.id !== snap.activeBot.id && !b.restored),
    t,
  );
  if (groups) {
    for (const group of snap.groups ?? []) {
      choices.push({ kind: "group", id: group.id, name: group.title, count: group.members.length });
    }
  }
  for (const r of snap.routines) {
    if (
      r.owner === snap.me &&
      r.bot === snap.activeBot.id &&
      r.enabled &&
      recapDelay(r.schedule) === undefined &&
      !draftSchedule(r.schedule)
    ) {
      choices.push({ kind: "routine", id: r.id, name: r.name, subtitle: formatRoutineSubtitle(r, t) });
    }
  }
  for (const app of applicationMentions(snap, t, telegram, shellApps)) {
    choices.push({ kind: "app", ...app });
  }
  if (groups && snap.bots.filter((b) => b.scope === "self").length > 1) {
    choices.push({ kind: "new", id: "new", name: t("New Group Chat") });
  }
  return choices;
}

function queryAt(
  input: HTMLTextAreaElement,
): { readonly value: string; readonly term: string; readonly start: number; readonly end: number } | undefined {
  const { value, selectionStart: caret, selectionEnd } = input;
  if (!caret || caret !== selectionEnd) return undefined;
  const before = value.slice(0, caret);
  const start = Math.max(before.lastIndexOf("@"), before.lastIndexOf("＠"));
  if (start < 0 || caret - start > 51) return undefined;
  const prefix = before.slice(0, start);
  if (!mentionStart(prefix)) return undefined;
  const term = before.slice(start + 1);
  if (!/^(?! )[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Join_Control} _・-]*$/u.test(term)) return undefined;
  const suffix = /^[\p{Script=Latin}\p{N}_-]*/u.exec(value.slice(caret))?.[0] ?? "";
  return { value, term, start, end: caret + suffix.length };
}

const fold = (s: string): string => s.toLocaleLowerCase().replace(/[\s_-]/gu, "");

interface MentionsController {
  readonly edit: (el: HTMLTextAreaElement) => void;
  readonly highlights: ReactNode;
  readonly keyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly toggleBot: (bot: DemosBot) => void;
  readonly attrs: {
    readonly onScroll: () => void;
    readonly "aria-autocomplete": "list";
    readonly "aria-controls": string | undefined;
    readonly "aria-activedescendant": string | undefined;
    readonly onClick: () => void;
    readonly onBlur: () => void;
    readonly onCompositionStart: () => void;
    readonly onCompositionEnd: () => void;
  };
  readonly popup: ReactNode;
}

export function useMentions({
  input,
  value,
  items,
  bindings = [],
  change,
  create,
  t,
}: {
  readonly input: RefObject<HTMLTextAreaElement | null>;
  readonly value: string;
  readonly items: () => Mention[];
  readonly bindings?: readonly Binding[] | undefined;
  readonly change: (draft: string, bindings: Binding[]) => void;
  readonly create?: (() => void) | undefined;
  readonly t: DemosTranslator;
}): MentionsController {
  const id = useId();
  const [query, setQuery] = useState<ReturnType<typeof queryAt>>();
  const [index, setIndex] = useState(0);
  const composing = useRef(false);
  const options = useRef<HTMLDivElement>(null);
  const current = query?.value === value ? query : undefined;
  const needle = fold(current?.term ?? "");
  const candidates = current ? items() : [];
  const rows = candidates.filter((item) => fold(item.name).includes(needle) || (item.kind === "app" && fold(item.id).includes(needle)));
  const duplicates = new Map<string, Mention[]>();
  for (const row of rows) {
    const key = `${row.kind}:${row.name}`;
    const group = duplicates.get(key);
    if (group) group.push(row);
    else duplicates.set(key, [row]);
  }
  const active = Math.min(index, rows.length - 1);
  const visible = Boolean(current && rows.length > 0);
  const close = (): void => setQuery(undefined);
  const update = (el: HTMLTextAreaElement): void => {
    const next = !composing.current && document.activeElement === el ? queryAt(el) : undefined;
    setQuery(next && !bindings.some((b) => b.start === next.start && next.value.slice(b.start, b.end) === `@${b.name}`) ? next : undefined);
    setIndex(0);
  };
  useLayoutEffect(() => {
    if (visible) options.current?.children[active]?.scrollIntoView?.({ block: "nearest" });
  }, [visible, active]);
  const pick = (row: Mention, range = current): void => {
    if (!range || input.current?.value !== value) return;
    close();
    if (row.kind === "new") {
      create?.();
      return;
    }
    const prefix = value.slice(0, range.start);
    const before = prefix && !mentionStart(prefix) ? `${prefix} ` : prefix;
    const start = before.length;
    const tail = value.slice(range.end);
    const token = `@${row.name}`;
    const end = start + token.length;
    const draft = before + token + (tail.startsWith(" ") ? "" : " ") + tail;
    const kept = editedBindings(value, draft, bindings, end).filter((b) => b.end <= start || b.start >= end);
    change(
      draft,
      [...kept, { kind: row.kind, id: row.id, name: row.name, start, end }].sort((a, b) => a.start - b.start),
    );
    const field = input.current;
    field?.focus({ preventScroll: true });
    const caret = end + 1;
    requestAnimationFrame(() => {
      if (field && document.activeElement === field && field.value === draft) field.setSelectionRange(caret, caret);
    });
  };
  const toggleBot = (bot: DemosBot): void => {
    const selected = bindings.find((b) => b.kind === "bot" && b.id === bot.id);
    if (!selected) {
      let start = 0;
      for (const item of bindings) {
        if (item.start !== start) break;
        start = item.end + (value[item.end] === " " ? 1 : 0);
      }
      pick({ kind: "bot", id: bot.id, name: botTitleOf(bot, t), bot }, current ?? { value, term: "", start, end: start });
      return;
    }
    close();
    const draft = value.slice(0, selected.start) + value.slice(selected.end + (value[selected.end] === " " ? 1 : 0));
    change(draft, editedBindings(value, draft, bindings, selected.start));
    input.current?.focus({ preventScroll: true });
  };
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229 || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) {
      return false;
    }
    if (e.key === "Backspace" && !visible) {
      const field = e.currentTarget;
      const item = bindings.find((b) => b.end === field.selectionEnd || (value[b.end] === " " && b.end + 1 === field.selectionEnd));
      if (item && (field.selectionStart === field.selectionEnd || field.selectionStart === item.start)) {
        e.preventDefault();
        if (field.selectionStart !== item.start) field.setSelectionRange(item.start, field.selectionEnd);
        else {
          const draft = value.slice(0, item.start) + value.slice(field.selectionEnd);
          change(draft, editedBindings(value, draft, bindings, item.start));
          requestAnimationFrame(() => {
            if (field.value === draft) field.setSelectionRange(item.start, item.start);
          });
        }
        return true;
      }
    }
    if (!visible) return false;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      setIndex((active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && rows[active]) {
      pick(rows[active]);
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  const mirror = useRef<HTMLDivElement>(null);
  const sync = (): void => {
    if (mirror.current && input.current) mirror.current.scrollTop = input.current.scrollTop;
  };
  return {
    edit: (el: HTMLTextAreaElement) => {
      change(el.value, editedBindings(value, el.value, bindings, el.selectionStart));
      update(el);
    },
    highlights: bindings.length ? (
      <div className="dm-mention-mirror" ref={mirror} dir="auto" aria-hidden="true">
        {bindings.flatMap((b, i) => [
          value.slice(bindings[i - 1]?.end ?? 0, b.start),
          <mark key={b.start} data-mention-chip={b.kind}>
            {value.slice(b.start, b.end)}
          </mark>,
        ])}
        {value.slice(bindings.at(-1)?.end)}
      </div>
    ) : null,
    keyDown,
    toggleBot,
    attrs: {
      onScroll: sync,
      "aria-autocomplete": "list" as const,
      "aria-controls": visible ? id : undefined,
      "aria-activedescendant": visible ? `${id}-${active}` : undefined,
      onClick: () => {
        if (input.current) update(input.current);
      },
      onBlur: () => close(),
      onCompositionStart: () => {
        composing.current = true;
        close();
      },
      onCompositionEnd: () => {
        composing.current = false;
        if (input.current) update(input.current);
      },
    },
    popup: visible ? (
      <div ref={options} id={id} className="dm-mentions" role="listbox" aria-label={t("Agents")}>
        {rows.map((item, i) => {
          const key = `${item.kind}:${item.id}`;
          const same = duplicates.get(`${item.kind}:${item.name}`);
          const rightBadge =
            item.kind === "bot"
              ? t("Bot")
              : item.kind === "group"
                ? t("Group", { $ctx: "mention.kind" })
                : item.kind === "routine"
                  ? t("Routine")
                  : item.kind === "app"
                    ? item.status
                    : undefined;
          return (
            <button
              key={key}
              type="button"
              id={`${id}-${i}`}
              role="option"
              aria-label={item.kind === "new" ? item.name : `@${item.name}`}
              aria-description={item.kind === "app" ? item.status : undefined}
              tabIndex={-1}
              aria-selected={i === active}
              data-mention={key}
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onPointerMove={(e) => {
                if (e.pointerType === "mouse") setIndex(i);
              }}
              onClick={() => pick(item)}
            >
              {item.kind === "bot" ? (
                <BotAvatar bot={item.bot} />
              ) : item.kind === "app" ? (
                <AppBadge app={item.id} icon={item.icon} color={item.color} size="lg" />
              ) : (
                <span className="dm-mention-icon" data-kind={item.kind} aria-hidden="true">
                  {item.kind === "new" ? "＋" : <DrawerIcon icon={item.kind === "group" ? "group" : "routine"} />}
                </span>
              )}
              <span className="dm-mention-main">
                <span className="dm-mention-title" dir="auto">
                  {item.name}
                </span>
                {same && same.length > 1 ? <small className="dm-mention-dup">{same.indexOf(item) + 1}</small> : null}
                {item.kind === "group" ? (
                  <span className="dm-mention-sub">{formatGroupBotCount(item.count, t)}</span>
                ) : item.kind === "routine" ? (
                  <span className="dm-mention-sub" dir="auto">
                    {item.subtitle}
                  </span>
                ) : null}
              </span>
              {rightBadge ? <small className="dm-mention-meta">{rightBadge}</small> : null}
            </button>
          );
        })}
      </div>
    ) : current && candidates.length && needle && !current.term.includes(" ") ? (
      <div className="dm-mentions" role="status">
        {t("No matches")}
      </div>
    ) : null,
  };
}
