import { type RefObject, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { projectChat } from "../chat.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import type { DemosTranslator } from "./shared.ts";
import "./chat-find.css";

interface FindProps {
  readonly opener: RefObject<(() => void) | null>;
  readonly feed: RefObject<HTMLDivElement | null>;
  readonly composer: RefObject<HTMLTextAreaElement | null>;
  readonly finding: RefObject<boolean>;
  readonly following: RefObject<boolean>;
  readonly syncing: boolean;
  readonly rows: ReturnType<typeof projectChat>["rows"];
  readonly target: { readonly key: string } | undefined;
  readonly t: DemosTranslator;
}

interface Match {
  readonly key: string;
  readonly bubble: HTMLElement;
  readonly ranges: readonly Range[];
}

function rangesFor(message: HTMLElement, pattern: RegExp) {
  if (message.textContent.search(pattern) < 0) return [];
  const runs: { node: Text; start: number }[] = [];
  const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
  let text = "";
  let block: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text) || !node.length || node.parentElement?.closest(".dm-md-codehead, .dm-table-tools, [aria-hidden=true]"))
      continue;
    const parent = node.parentElement?.closest("p, li, th, td, h2, h3, h4, blockquote, pre, .dm-user-chip") ?? null;
    if (block !== parent && text) text += "\n";
    block = parent;
    runs.push({ node, start: text.length });
    text += node.data;
  }
  const ranges: Range[] = [];
  let i = 0;
  for (const match of text.matchAll(pattern)) {
    const from = match.index;
    const to = from + match[0].length;
    while ((runs[i + 1]?.start ?? Infinity) <= from) i++;
    const start = runs[i];
    while ((runs[i + 1]?.start ?? Infinity) < to) i++;
    const end = runs[i];
    if (!start || !end) continue;
    const range = document.createRange();
    range.setStart(start.node, from - start.start);
    range.setEnd(end.node, to - end.start);
    ranges.push(range);
  }
  return ranges;
}

function center(feed: HTMLElement, bubble: HTMLElement, range?: Range) {
  const history = bubble.closest<HTMLDetailsElement>("details.dm-prompt-history");
  if (history) history.open = true;
  const rect = range?.getBoundingClientRect?.() ?? bubble.getBoundingClientRect();
  const offset = rect.top - feed.getBoundingClientRect().top;
  feed.scrollTop += offset - Math.max(8, (feed.clientHeight - rect.height) / 2);
}

export function ChatFind({ opener, feed, composer, finding, following, rows, syncing, target, t }: FindProps) {
  const input = useRef<HTMLInputElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState<string>();
  const open = query !== undefined;
  const [results, setResults] = useState<{ needle: string; hits: Match[]; index: number }>();
  const composing = useRef(false);
  const jump = target && rows.some((row) => row.key === target.key) ? target : undefined;
  const show = () => {
    if (open) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
      return;
    }
    const from = document.activeElement;
    restore.current = from instanceof HTMLElement && from.closest(".dm-stage") ? from : composer.current;
    composing.current = false;
    setQuery("");
  };
  useImperativeHandle(opener, () => show);
  useLayoutEffect(() => {
    finding.current = open;
    if (open) input.current?.focus({ preventScroll: true });
  }, [finding, open]);
  useEffect(() => {
    const list = feed.current;
    if (!jump || !list) return;
    const bubble = [...list.querySelectorAll<HTMLElement>("[data-chat-message]")].find((node) => node.dataset.chatMessage === jump.key);
    if (!bubble) return;
    setQuery(undefined);
    following.current = false;
    bubble.dataset.arrival = "";
    center(list, bubble);
    const clear = () => {
      delete bubble.dataset.arrival;
    };
    const timer = setTimeout(clear, 3000);
    return () => {
      clearTimeout(timer);
      clear();
    };
  }, [jump, feed, following]);

  const needle = query?.trim();
  useLayoutEffect(() => {
    const list = feed.current;
    if (!needle || !list || !rows.length) {
      setResults(undefined);
      return;
    }
    const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    const hits: Match[] = [];
    for (const bubble of list.querySelectorAll<HTMLElement>("[data-chat-message]")) {
      const key = bubble.dataset.chatMessage;
      const ranges = rangesFor(bubble, pattern);
      if (key && ranges.length) hits.push({ key, bubble, ranges });
    }
    setResults((previous) => {
      const keep = previous?.needle === needle ? previous.hits[previous.index]?.key : undefined;
      const index = keep ? hits.findIndex((hit) => hit.key === keep) : -1;
      return { needle, hits, index: index < 0 ? hits.length - 1 : index };
    });
  }, [needle, rows, feed]);

  const last = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const list = feed.current;
    if (!results || !list) {
      last.current = undefined;
      return;
    }
    const { hits, index } = results;
    const selected = hits[index];
    const matches = typeof Highlight !== "undefined" && globalThis.CSS?.highlights ? new Highlight() : undefined;
    const active = matches && new Highlight();
    for (const hit of hits) {
      hit.bubble.dataset.find = hit === selected ? "current" : "match";
      const group = hit === selected ? active : matches;
      for (const range of hit.ranges) group?.add(range);
    }
    if (active && matches) {
      CSS.highlights.set("dm-find", matches);
      CSS.highlights.set("dm-find-current", active);
    }
    if (selected && last.current !== selected.key) center(list, selected.bubble, selected.ranges[0]);
    last.current = selected?.key;
    return () => {
      for (const hit of hits) delete hit.bubble.dataset.find;
      if (active && matches) {
        CSS.highlights.delete("dm-find");
        CSS.highlights.delete("dm-find-current");
      }
    };
  }, [results, feed]);

  if (!open) return null;
  const total = results?.hits.length ?? 0;
  const move = (delta: number) => {
    if (results && total) setResults({ ...results, index: (results.index + delta + total) % total });
  };
  const close = () => {
    composing.current = false;
    setQuery(undefined);
    (restore.current?.isConnected ? restore.current : composer.current)?.focus({ preventScroll: true });
    restore.current = null;
  };
  return (
    <form
      className="dm-find"
      onSubmit={(event) => event.preventDefault()}
      aria-label={t("Find in Chat")}
      onKeyDown={(event) => {
        if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        } else if (event.key === "Enter" && event.target === input.current) {
          event.preventDefault();
          move(event.shiftKey ? -1 : 1);
        }
      }}
    >
      <DrawerIcon icon="search" />
      <input
        ref={input}
        type="text"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        dir="auto"
        aria-label={t("Find in Chat")}
        placeholder={t("Find in chat")}
        value={query}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onChange={(event) => {
          last.current = undefined;
          setQuery(event.currentTarget.value);
        }}
      />
      <output aria-live="polite" aria-busy={syncing && !total}>
        {needle ? (results && total ? `${results.index + 1} / ${total}` : syncing ? t("Syncing…") : t("No matches")) : ""}
      </output>
      <button type="button" aria-label={t("Previous Match")} disabled={total < 2} onClick={() => move(-1)}>
        <DrawerIcon icon="chevron" />
      </button>
      <button type="button" aria-label={t("Next Match")} disabled={total < 2} onClick={() => move(1)}>
        <DrawerIcon icon="chevron" />
      </button>
      <button type="button" aria-label={t("Close")} onClick={close}>
        <DrawerIcon icon="close" />
      </button>
    </form>
  );
}
