import { draftSchedule, recapDelay } from "@pol/app-kit";
import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { type Binding, collapseMentionRemoval, editedBindings, endsName, mentionStart } from "../mention-bindings.ts";
import type { DemosBot, DemosSnapshot } from "../model.ts";
import { AppBadge, type ShellAppLike } from "./app-badge.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import {
  type MentionSkillInput,
  type NormalizedMentionSkill,
  normalizeMentionSkills,
  peekInstalledMentionSkills,
  rememberInstalledMentionSkills,
} from "./mention-capsule.tsx";
import { applicationMentions } from "./mention-connections.tsx";
import type { DemosWorkFace } from "./panel-cache.ts";
import { botTitleOf, type DemosTranslator, formatGroupBotCount, formatRoutineSubtitle } from "./shared.ts";
import "./mentions.css";

type Mention = { readonly id: string; readonly name: string } & (
  | { readonly kind: "bot"; readonly bot: DemosBot }
  | { readonly kind: "all"; readonly count: number; readonly subtitle: string }
  | { readonly kind: "group"; readonly count: number }
  | { readonly kind: "routine"; readonly subtitle: string }
  | { readonly kind: "skill"; readonly subtitle: string }
  | { readonly kind: "new" }
  | {
      readonly kind: "app";
      readonly status: string;
      readonly icon?: string | undefined;
      readonly color?: string | undefined;
    }
);

let boundSkillWork: DemosWorkFace | undefined;
const fetchedSkillScopes = new Set<string>();

export function bindMentionSkillLoader(work: DemosWorkFace): () => void {
  boundSkillWork = work;
  fetchedSkillScopes.clear();
  const offWake = work.onWake?.(() => {
    fetchedSkillScopes.clear();
  });
  return () => {
    offWake?.();
    fetchedSkillScopes.clear();
    if (boundSkillWork === work) boundSkillWork = undefined;
  };
}

function mentionSkillScopeOf(snap: DemosSnapshot): string {
  if (!snap.ready || !snap.me || !snap.canManageCity || snap.cityClosed || snap.scope !== "self" || snap.activeBot.scope !== "self") {
    return "";
  }
  return JSON.stringify([snap.city ?? "", snap.me, snap.activeBot.id, snap.learning?.current ?? ""]);
}

function peekWorkSkills(snap: DemosSnapshot, scope: string): readonly NormalizedMentionSkill[] {
  const work = boundSkillWork;
  if (!scope) return [];
  const cached = peekInstalledMentionSkills(scope);
  if (!work) return cached;
  const assistant =
    snap.city && snap.me ? work.peekBotSkills?.({ cityId: snap.city, owner: snap.me, bot: snap.activeBot.id, cityBot: false }) : undefined;
  const personal = work.peekSkills?.(snap)?.items;
  if (!assistant && !personal) return cached;
  return rememberInstalledMentionSkills(scope, [
    ...(assistant ?? []),
    ...(personal?.map((item) => ({ id: item.id, name: item.name })) ?? []),
  ]);
}

async function fetchWorkSkills(input: {
  readonly scope: string;
  readonly cityId: string;
  readonly owner: string;
  readonly botId: string;
  readonly canRemote: boolean;
}): Promise<readonly NormalizedMentionSkill[]> {
  const work = boundSkillWork;
  if (!work || !input.scope) return [];
  const [botRes, privRes] = await Promise.all([
    input.canRemote && input.cityId
      ? work.botSkills({ cityId: input.cityId, owner: input.owner, bot: input.botId, cityBot: false }).catch(() => undefined)
      : Promise.resolve(undefined),
    work.skills({}).catch(() => undefined),
  ]);
  if (!botRes?.ok && !privRes?.ok) return peekInstalledMentionSkills(input.scope);
  const previousAssistant =
    input.cityId && input.owner
      ? work.peekBotSkills?.({ cityId: input.cityId, owner: input.owner, bot: input.botId, cityBot: false })
      : undefined;
  const assistantList = botRes?.ok ? botRes.data.skills : (previousAssistant ?? []);
  const personalList = privRes?.ok ? privRes.data.items : [];
  return rememberInstalledMentionSkills(input.scope, [...assistantList, ...personalList.map((item) => ({ id: item.id, name: item.name }))]);
}

export function useInstalledMentionSkills(
  snap: DemosSnapshot,
  active: boolean,
  override?: readonly MentionSkillInput[] | undefined,
): readonly NormalizedMentionSkill[] {
  const scope = mentionSkillScopeOf(snap);
  const cityId = snap.city ?? "";
  const owner = snap.me;
  const botId = snap.activeBot.id;
  const canRemote = Boolean(cityId && owner && snap.mode === "agent" && snap.connection === "ready");
  const fetchKey = `${scope}:${String(canRemote)}`;
  const [loaded, setLoaded] = useState<{ readonly scope: string; readonly items: readonly NormalizedMentionSkill[] } | undefined>(() => {
    if (override !== undefined || !scope) return undefined;
    const initial = peekWorkSkills(snap, scope);
    return initial.length > 0 ? { scope, items: initial } : undefined;
  });

  useEffect(() => {
    if (override !== undefined || !active || !scope || !boundSkillWork || fetchedSkillScopes.has(fetchKey)) return;
    fetchedSkillScopes.add(fetchKey);
    let live = true;
    void fetchWorkSkills({ scope, cityId, owner, botId, canRemote }).then((items) => {
      if (live) setLoaded({ scope, items });
    });
    return () => {
      live = false;
    };
  }, [active, botId, canRemote, cityId, fetchKey, override, owner, scope]);

  if (override !== undefined) return normalizeMentionSkills(override);
  if (!scope) return [];
  if (loaded?.scope === scope) return loaded.items;
  return peekWorkSkills(snap, scope);
}

export function botMentions(bots: readonly DemosBot[], t: DemosTranslator): Mention[] {
  return bots.filter((b) => b.scope === "self").map((bot) => ({ kind: "bot", id: bot.id, name: botTitleOf(bot, t), bot }));
}

export function chatMentions(
  snap: DemosSnapshot,
  t: DemosTranslator,
  groups: boolean,
  telegram = false,
  shellApps?: readonly ShellAppLike[],
  skills?: readonly MentionSkillInput[],
): Mention[] {
  if (snap.scope !== "self" || snap.activeBot.scope !== "self" || !snap.canManageCity || snap.cityClosed) return [];
  const choices: Mention[] = [];
  const activeSelfBots = snap.bots.filter((b) => b.scope === "self" && !b.restored && !b.pending);
  if (activeSelfBots.length > 0) {
    choices.push({ kind: "all", id: "all", name: "all", count: activeSelfBots.length, subtitle: t("All Bots") });
  }
  choices.push(
    ...botMentions(
      snap.bots.filter((b) => b.id !== snap.activeBot.id && !b.restored),
      t,
    ),
  );
  if (groups) {
    for (const group of snap.groups ?? []) {
      choices.push({ kind: "group", id: group.id, name: group.title, count: group.members.length });
    }
  }
  const resolvedSkills = skills !== undefined ? normalizeMentionSkills(skills) : peekWorkSkills(snap, mentionSkillScopeOf(snap));
  for (const skill of resolvedSkills) {
    choices.push({ kind: "skill", id: skill.id, name: skill.name, subtitle: skill.summary });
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

function matchesMentionQuery(item: Mention, needle: string, t: DemosTranslator): boolean {
  if (!needle) return true;
  if (fold(item.name).includes(needle)) return true;
  if ((item.kind === "app" || item.kind === "skill") && fold(item.id).includes(needle)) return true;
  if (item.kind === "all" && fold(item.subtitle).includes(needle)) return true;
  if (item.kind === "skill" && needle.length >= 2) {
    const localizedSkill = fold(t("Skill"));
    if ("skill".startsWith(needle) || "skills".startsWith(needle) || localizedSkill.startsWith(needle)) {
      return true;
    }
  }
  return false;
}

function findUnboundMentionAtCaret(
  text: string,
  caretEnd: number,
  candidates: readonly Mention[],
): { readonly start: number; readonly tokenEnd: number } | undefined {
  if (caretEnd <= 1 || candidates.length === 0) return undefined;
  const hasTrailingSpace = text[caretEnd - 1] === " ";
  const tokenEnd = hasTrailingSpace ? caretEnd - 1 : caretEnd;
  if (tokenEnd <= 1) return undefined;
  const before = text.slice(0, tokenEnd);
  const sortedNames = candidates
    .filter((item) => item.kind !== "new" && item.name.trim() !== "")
    .map((item) => item.name)
    .sort((a, b) => b.length - a.length);
  for (const name of sortedNames) {
    const start = tokenEnd - (name.length + 1);
    if (start < 0) continue;
    const at = before[start];
    if (at !== "@" && at !== "＠") continue;
    if (before.slice(start + 1).toLocaleLowerCase() !== name.toLocaleLowerCase()) continue;
    if (!mentionStart(text.slice(0, start)) || !endsName(name, text.slice(tokenEnd))) continue;
    return { start, tokenEnd };
  }
  return undefined;
}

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
  const rows = candidates.filter((item) => matchesMentionQuery(item, needle, t));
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
  const removeCapsuleSpan = (field: HTMLTextAreaElement, start: number, end: number, tokenEnd: number): void => {
    close();
    const { draft } = collapseMentionRemoval(value, start, end, tokenEnd);
    change(draft, editedBindings(value, draft, bindings, start));
    requestAnimationFrame(() => {
      if (field.value === draft) field.setSelectionRange(start, start);
    });
  };
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229 || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) {
      return false;
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      const field = e.currentTarget;
      const selStart = field.selectionStart;
      const selEnd = field.selectionEnd;
      const bound =
        e.key === "Backspace"
          ? bindings.find(
              (b) =>
                (selStart === b.start && (selEnd === b.end || (value[b.end] === " " && selEnd === b.end + 1))) ||
                (selStart === selEnd && (b.end === selEnd || (value[b.end] === " " && b.end + 1 === selEnd))) ||
                (selStart >= b.start && selEnd <= b.end && !(selStart === b.start && selEnd === b.start)),
            )
          : bindings.find(
              (b) =>
                (selStart === b.start && (selEnd === b.end || (value[b.end] === " " && selEnd === b.end + 1))) ||
                (selStart >= b.start && selEnd < b.end),
            );
      if (bound) {
        e.preventDefault();
        const atTrailingEdge =
          e.key === "Backspace" && selStart === selEnd && (selEnd === bound.end || (value[bound.end] === " " && selEnd === bound.end + 1));
        const atLeadingEdge = e.key === "Delete" && selStart === selEnd && selStart === bound.start;
        if (atTrailingEdge) {
          close();
          field.setSelectionRange(bound.start, selEnd);
        } else if (atLeadingEdge) {
          close();
          field.setSelectionRange(bound.start, value[bound.end] === " " ? bound.end + 1 : bound.end);
        } else {
          removeCapsuleSpan(field, bound.start, Math.max(selEnd, bound.end), bound.end);
        }
        return true;
      }
      if (e.key === "Backspace" && !visible) {
        const unbound = findUnboundMentionAtCaret(value, selEnd, items());
        if (unbound && (selStart === selEnd || selStart === unbound.start)) {
          e.preventDefault();
          if (selStart !== unbound.start) {
            field.setSelectionRange(unbound.start, selEnd);
          } else {
            removeCapsuleSpan(field, unbound.start, selEnd, unbound.tokenEnd);
          }
          return true;
        }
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
              : item.kind === "all"
                ? formatGroupBotCount(item.count, t)
                : item.kind === "group"
                  ? t("Group", { $ctx: "mention.kind" })
                  : item.kind === "routine"
                    ? t("Routine")
                    : item.kind === "skill"
                      ? t("Skill")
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
                  {item.kind === "new" ? (
                    "＋"
                  ) : (
                    <DrawerIcon
                      icon={item.kind === "group" || item.kind === "all" ? "group" : item.kind === "skill" ? "skill" : "routine"}
                    />
                  )}
                </span>
              )}
              <span className="dm-mention-main">
                <span className="dm-mention-title" dir="auto">
                  {item.name}
                </span>
                {same && same.length > 1 ? <small className="dm-mention-dup">{same.indexOf(item) + 1}</small> : null}
                {item.kind === "group" ? (
                  <span className="dm-mention-sub">{formatGroupBotCount(item.count, t)}</span>
                ) : (item.kind === "routine" || item.kind === "all" || item.kind === "skill") && item.subtitle ? (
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
