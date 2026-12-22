import type { EntryProps, SourceHook } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import type { PageLink, PanelInfo } from "@pol/ui-layout";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { BarPicture, CommandPaletteFace, CommandPaletteUi, SwitchApp } from "../model.ts";
import { BarImage } from "./parts.tsx";
import { canSee, useCitySearch } from "./use-search.ts";

interface SwitchItem {
  readonly key: string;
  readonly appName?: string;
  readonly page?: string;
  readonly title: string;
  readonly path: string;
  readonly picture: BarPicture;
  readonly terms: string;
}

export function isAppleShortcutPlatform(platform: string, userAgent: string): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform) || /Mac OS X|Macintosh|iPhone|iPad|iPod/i.test(userAgent);
}

export function shortcutHint(apple: boolean): string {
  return apple ? "⌘K" : "Ctrl+K";
}

export function matchesCommandShortcut(
  event: {
    readonly key: string;
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
    readonly defaultPrevented?: boolean;
    readonly isComposing?: boolean;
    readonly keyCode?: number;
    readonly target?: EventTarget | null;
  },
  apple: boolean,
): boolean {
  if (event.defaultPrevented) return false;
  if (event.isComposing || event.keyCode === 229) return false;
  if (event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== "k") return false;
  if (event.metaKey && !event.ctrlKey) return true;
  if (event.ctrlKey && !event.metaKey) {
    if (!apple) return true;
    const el = event.target instanceof HTMLElement ? event.target : null;
    const editable =
      el !== null && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
    return !editable;
  }
  return false;
}

export function isSwitchItemCurrent(
  { path, activePanelId }: Pick<PanelInfo, "path" | "activePanelId">,
  item: Pick<PaletteChoice, "path" | "page">,
): boolean {
  if (item.page) return activePanelId === item.page;
  return path === item.path || (item.path !== "/" && path.startsWith(`${item.path}/`));
}

export function buildSwitchItems(
  installed: readonly SwitchApp[],
  loaded: boolean,
  resident: boolean,
  roles: readonly string[],
  navigation: readonly PageLink[],
  includeExtendedShell: boolean,
): SwitchItem[] {
  const items: SwitchItem[] = [];
  for (const app of installed) {
    if (!includeExtendedShell && app.desk === false) continue;
    if (!canSee(app.for, { loaded, resident, roles })) continue;
    items.push({
      key: app.id,
      appName: app.name,
      title: app.title,
      path: app.path,
      picture: { app: { icon: app.icon, color: app.color } },
      terms: `${app.title} ${app.name} ${app.path}`.toLowerCase(),
    });
  }
  const seen = new Set(items.map((item) => item.path));
  for (const page of navigation) {
    if (!includeExtendedShell && !page.switcher) continue;
    if (seen.has(page.path)) continue;
    seen.add(page.path);
    items.push({
      key: `page:${page.key}`,
      page: page.key,
      title: page.title,
      path: page.path,
      picture: page.picture,
      terms: `${page.title} ${page.terms ?? ""} ${page.path}`.toLowerCase(),
    });
  }
  return items;
}

interface CommandStoreProps {
  readonly useStore: SourceHook<CommandPaletteUi>;
  readonly actions: {
    readonly setQuery: (query: string) => void;
    readonly setActive: (key: string) => void;
    readonly reset: () => void;
  };
}

type CommandPaletteProps = EntryProps<"shell.overlay", CommandPaletteFace, never, "pol-shell"> & CommandStoreProps;

interface PaletteChoice {
  readonly source?: string;
  readonly detail?: string;
  readonly key: string;
  readonly appName?: string;
  readonly page?: string;
  readonly title: string;
  readonly path: string;
  readonly home?: boolean;
  readonly picture?: BarPicture;
  readonly terms: string;
}

function highlight(text: string, needle: string): ReactNode {
  const at = text.toLowerCase().indexOf(needle);
  if (!needle || at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + needle.length)}</mark>
      {text.slice(at + needle.length)}
    </>
  );
}

export function CommandPaletteView({
  useCommandOpen,
  useMe,
  searchBus,
  watchSearch,
  useMark,
  chatHome,
  useSwitchApps,
  useCity,
  usePanelInfo,
  useStore,
  actions,
  useNavigation,
  close,
  go,
  preload,
  shortcut,
  t,
}: CommandPaletteProps): ReactNode {
  const open = useCommandOpen((v) => v);
  const panel = usePanelInfo((info) => info);
  const path = panel.path;
  const navigation = useNavigation((items) => items);
  const me = useMe((m) => m.did);
  const did = useCity((c) => c.did);
  const cityName = useCity((c) => c.name) || t("This city");
  const loaded = useCity((c) => c.loaded);
  const resident = useCity((c) => c.resident);
  const roles = useCity((c) => c.roles);
  const installed = useSwitchApps((list) => list);
  const query = useStore((s) => s.query);
  const active = useStore((s) => s.active);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [filter, setFilter] = useState("");
  const [composing, setComposing] = useState(false);
  const [owner, setOwner] = useState({ did, me });
  const changed = owner.me !== me || owner.did !== did;

  useEffect(() => {
    if (changed) {
      setOwner({ did, me });
      if (open) close();
    }
    if (!open || changed) {
      actions.reset();
      setFilter("");
      setComposing(false);
    }
  }, [open, changed, did, me, close, actions]);

  const homeTitle = t("Back to {name} Home", { name: cityName });
  const appItems = buildSwitchItems(installed, loaded, resident, roles, navigation, true);
  const allChoices: PaletteChoice[] = [
    {
      key: "home",
      title: homeTitle,
      path: "/",
      home: true,
      terms: `${homeTitle} ${cityName} home desk desktop 桌面 首页 /`.toLowerCase(),
    },
    ...appItems,
  ];

  const term = open && !changed ? query.trim() : "";
  const needle = term.toLowerCase();
  const offline = useMark((m) => m.link === "down");
  const firstSync = useMark((m) => m.line?.flow === "both");
  const { sources, scope, batches, pending, failed, syncing } = useCitySearch(
    searchBus,
    composing ? "" : term,
    filter,
    {
      apps: installed,
      loaded,
      did,
      me,
      resident,
      roles,
    },
    watchSearch,
  );
  const receiving = !!term && scope !== "apps" && !offline && (firstSync || syncing || !loaded);
  const choices = !scope || scope === "apps" ? allChoices.filter((c) => c.terms.includes(needle)) : [];
  for (const { app, matches } of batches) {
    for (const item of matches ?? []) {
      const date = item.at === undefined ? "" : fmt.stamp(item.at);
      choices.push({
        key: app.id + ":" + item.path,
        title: item.title,
        source: item.draft ? t("Draft") : item.bot || app.title,
        detail: [item.mine ? t("You") : "", date, item.detail].filter(Boolean).join(" · "),
        path: app.name === "demos" && chatHome?.() && path === "/" ? "/" + item.path.slice(app.path.length) : item.path,
        picture: { app: { icon: app.icon, color: app.color } },
        terms: "",
      });
    }
  }
  const showSync = receiving && choices.length > 0;
  const filters = [
    { value: "", label: t("All") },
    { value: "apps", label: t("Apps") },
    ...sources
      .map((app) => ({ value: app.name, label: app.title }))
      .sort((a, b) => Number(b.value === "demos") - Number(a.value === "demos")),
  ];
  const safeIndex =
    choices.length === 0
      ? -1
      : Math.max(
          0,
          choices.findIndex((item) => item.key === active),
        );

  useEffect(() => {
    if (!open || safeIndex < 0) return;
    const picked = choices[safeIndex];
    if (picked?.appName) preload?.(picked.appName);
    const row = listRef.current?.querySelector<HTMLElement>(`[data-cmd-idx="${safeIndex}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [open, safeIndex, choices, preload]);

  const selectChoice = (choice: PaletteChoice): void => {
    close();
    actions.reset();
    if (choice.path !== path) go(choice.path);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = choices[(safeIndex + step + choices.length) % choices.length];
      if (next) actions.setActive(next.key);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = safeIndex >= 0 ? choices[safeIndex] : undefined;
      if (target) selectChoice(target);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          close();
          actions.reset();
        }
      }}
      title={t("Search Pol")}
      closeLabel={t("Cancel")}
      closable={false}
      className="city-cmd-sheet"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        inputRef.current?.focus();
      }}
    >
      <div className="city-cmd-head">
        <i className="city-cmd-search-ico" aria-hidden="true">
          <Icon name="i-search" />
        </i>
        <input
          ref={inputRef}
          type="text"
          className="city-cmd-input"
          value={query}
          role="combobox"
          aria-controls={listId}
          aria-expanded={open}
          aria-activedescendant={safeIndex === -1 ? undefined : listId + "-" + safeIndex}
          autoComplete="off"
          maxLength={200}
          placeholder={t("Search Pol")}
          aria-label={t("Search Pol")}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(event) => actions.setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="city-cmd-esc" onClick={close}>
          <span>Esc</span>
          <span>{t("Cancel")}</span>
        </button>
      </div>
      {(term || scope) && sources.length > 0 ? (
        <fieldset className="city-cmd-filters" aria-label={t("Search in")}>
          {filters.map(({ value, label }) => (
            <button
              type="button"
              key={value}
              aria-pressed={scope === value}
              onClick={() => {
                setFilter(value);
                actions.setActive("");
                inputRef.current?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </fieldset>
      ) : null}
      <div ref={listRef} id={listId} className="city-cmd-list" role="listbox" aria-label={t("Search Pol")} aria-busy={pending || receiving}>
        {choices.length === 0 ? (
          <p className="city-cmd-empty">
            {pending || composing
              ? t("Searching…")
              : failed.length
                ? t("Search incomplete")
                : receiving
                  ? t("Syncing…")
                  : offline && scope !== "apps"
                    ? t("No results on this device")
                    : t("No results")}
          </p>
        ) : (
          choices.map((item, idx) => {
            const current = !item.source && isSwitchItemCurrent(panel, item);
            const selected = idx === safeIndex;
            const warm = item.appName ? () => preload?.(item.appName as string) : undefined;
            return (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={selected}
                aria-current={current ? "page" : undefined}
                id={listId + "-" + idx}
                tabIndex={-1}
                data-cmd-idx={idx}
                className={`city-cmd-item${selected ? " active" : ""}${current ? " current" : ""}`}
                onPointerEnter={() => {
                  actions.setActive(item.key);
                  warm?.();
                }}
                onFocus={warm}
                onClick={() => selectChoice(item)}
              >
                {item.home ? (
                  <i className="city-sig">
                    <Sigil value={did} size={24} />
                  </i>
                ) : item.picture ? (
                  <BarImage picture={item.picture} title={undefined} />
                ) : null}
                <span className="city-cmd-copy">
                  <span className="city-cmd-item-title" dir="auto">
                    {highlight(item.title, needle)}
                  </span>
                  {item.detail ? (
                    <span className="city-cmd-detail" dir="auto">
                      {highlight(item.detail, needle)}
                    </span>
                  ) : null}
                </span>
                {item.source ? (
                  <span className="city-cmd-source">{item.source}</span>
                ) : current ? (
                  <span className="city-cmd-badge">{t("Current")}</span>
                ) : null}
              </button>
            );
          })
        )}
      </div>
      <div className="city-cmd-foot" data-idle={!pending && !failed.length && !showSync ? "" : undefined}>
        <span role="status">
          {pending
            ? t("Searching…")
            : showSync
              ? t("Syncing…")
              : failed.length
                ? t("Unavailable: {apps}", { apps: failed.join(", ") })
                : t("↑↓ Navigate · ↵ Open · Esc Close")}
        </span>
        <kbd className="city-cmd-kbd">{shortcut}</kbd>
      </div>
    </Sheet>
  );
}
