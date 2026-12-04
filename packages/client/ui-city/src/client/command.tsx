import type { EntryProps, SourceHook } from "@pol/ui";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import type { BarPicture, CityWords, CommandPaletteFace, CommandPaletteUi, SwitchApp } from "../model.ts";
import { BarImage } from "./parts.tsx";

interface SwitchItem {
  readonly key: string;
  readonly appName?: string;
  readonly title: string;
  readonly path: string;
  readonly picture: BarPicture;
  readonly terms: string;
}

const SETTINGS_MARK = { icon: "i-gear", color: "blue" } as const;
const PASSPORT_MARK = { icon: "p-passport", color: "blue" } as const;
const WORKSHOP_PICTURE: BarPicture = { art: "stoa", ground: "kiln" };
const VAULT_PICTURE: BarPicture = { art: "pithos" };
const LOG_PICTURE: BarPicture = { art: "stele" };

/** Detect whether the host OS uses Command (`⌘`) as its primary shortcut modifier. */
export function isAppleShortcutPlatform(platform: string, userAgent: string): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform) || /Mac OS X|Macintosh|iPhone|iPad|iPod/i.test(userAgent);
}

/** Human-readable keyboard shortcut label for the quick-jump command palette. */
export function shortcutHint(apple: boolean): string {
  return apple ? "⌘K" : "Ctrl+K";
}

/** Match cross-platform `⌘K` (Apple) and `Ctrl+K` (Windows/Linux/ChromeOS) without hijacking IME or Emacs input editing. */
export function matchesCommandShortcut(
  event: {
    readonly key: string;
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
    readonly isComposing?: boolean;
    readonly keyCode?: number;
    readonly target?: EventTarget | null;
  },
  apple: boolean,
): boolean {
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

/** Check whether the current route `path` belongs to `itemPath`. */
export function isSwitchItemCurrent(path: string, itemPath: string): boolean {
  if (itemPath === "/") return path === "/";
  if (itemPath === "/settings") {
    return path === "/settings" || path === "/me" || path.startsWith("/settings/hall");
  }
  return path === itemPath || path.startsWith(`${itemPath}/`);
}

/** Build visible app switcher entries filtered by city standing, optionally appending core shell destinations. */
export function buildSwitchItems(
  installed: readonly SwitchApp[],
  loaded: boolean,
  resident: boolean,
  roles: readonly string[],
  words: CityWords,
  t: (key: string, params?: Readonly<Record<string, unknown>>) => string,
  includeExtendedShell: boolean,
): SwitchItem[] {
  const canSee = (audience: readonly string[]): boolean => {
    if (audience.length === 0) return true;
    if (!loaded) return false;
    for (const kind of audience) {
      if (kind === "resident" && resident) return true;
      if (roles.includes(kind)) return true;
    }
    return false;
  };

  const items: SwitchItem[] = [];
  for (const app of installed) {
    if (!canSee(app.for)) continue;
    items.push({
      key: app.id,
      appName: app.name,
      title: app.title,
      path: app.path,
      picture: { app: { icon: app.icon, color: app.color } },
      terms: `${app.title} ${app.name} ${app.path}`.toLowerCase(),
    });
  }
  if (includeExtendedShell && !items.some((i) => i.path === "/workshop")) {
    const title = words.kiln("Workshop");
    items.push({
      key: "workshop",
      title,
      path: "/workshop",
      picture: WORKSHOP_PICTURE,
      terms: `${title} workshop store apps /workshop`.toLowerCase(),
    });
  }
  if (!items.some((i) => i.path === "/passport")) {
    const title = words.passport("Passport");
    items.push({
      key: "passport",
      title,
      path: "/passport",
      picture: { app: PASSPORT_MARK },
      terms: `${title} passport identity /passport`.toLowerCase(),
    });
  }
  if (!items.some((i) => i.path === "/settings")) {
    const title = words.kiln("Settings");
    items.push({
      key: "settings",
      title,
      path: "/settings",
      picture: { app: SETTINGS_MARK },
      terms: `${title} settings preferences /settings`.toLowerCase(),
    });
  }
  if (includeExtendedShell && !items.some((i) => i.path === "/settings/vault")) {
    const title = t("Data Vault");
    items.push({
      key: "vault",
      title,
      path: "/settings/vault",
      picture: VAULT_PICTURE,
      terms: `${title} vault pod backup data /settings/vault`.toLowerCase(),
    });
  }
  if (includeExtendedShell && !items.some((i) => i.path === "/settings/log")) {
    const title = t("Signed Records");
    items.push({
      key: "log",
      title,
      path: "/settings/log",
      picture: LOG_PICTURE,
      terms: `${title} log records signatures /settings/log`.toLowerCase(),
    });
  }
  return items;
}

interface CommandStoreProps {
  readonly useStore: SourceHook<CommandPaletteUi>;
  readonly actions: {
    readonly setQuery: (query: string) => void;
    readonly setActive: (index: number) => void;
    readonly reset: () => void;
  };
}

type CommandPaletteProps = EntryProps<"shell.overlay", CommandPaletteFace, never, "pol-shell"> & CommandStoreProps;

interface PaletteChoice {
  readonly key: string;
  readonly appName?: string;
  readonly title: string;
  readonly path: string;
  readonly home?: boolean;
  readonly picture?: BarPicture;
  readonly terms: string;
}

/** Global keyboard command palette (`⌘K` / `Ctrl+K`) for instant navigation to the city desktop, installed apps, or shell pages. */
export function CommandPaletteView({
  useCommandOpen,
  useSwitchApps,
  useCity,
  usePanelInfo,
  useStore,
  actions,
  words,
  close,
  go,
  preload,
  shortcut,
  t,
}: CommandPaletteProps): ReactNode {
  const open = useCommandOpen((v) => v);
  const path = usePanelInfo((info) => info.path);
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

  useEffect(() => {
    if (!open) actions.reset();
  }, [open, actions]);

  const homeTitle = t("Back to {name} Home", { name: cityName });
  const appItems = buildSwitchItems(installed, loaded, resident, roles, words, t, true);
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

  const needle = query.trim().toLowerCase();
  const choices = needle === "" ? allChoices : allChoices.filter((c) => c.terms.includes(needle));
  const safeIndex = choices.length === 0 ? -1 : Math.min(Math.max(0, active), choices.length - 1);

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
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (choices.length > 0) actions.setActive((safeIndex + 1) % choices.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (choices.length > 0) actions.setActive((safeIndex - 1 + choices.length) % choices.length);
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
      title={t("Quick Jump")}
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
          placeholder={t("Search apps or pages…")}
          aria-label={t("Search apps or pages…")}
          onChange={(event) => actions.setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="city-cmd-esc" onClick={close}>
          Esc
        </button>
      </div>
      <div ref={listRef} className="city-cmd-list" role="listbox" aria-label={t("Quick Jump")}>
        {choices.length === 0 ? (
          <p className="city-cmd-empty">{t("No matching apps or pages")}</p>
        ) : (
          choices.map((item, idx) => {
            const current = isSwitchItemCurrent(path, item.path);
            const selected = idx === safeIndex;
            const warm = item.appName ? () => preload?.(item.appName as string) : undefined;
            return (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={selected}
                aria-current={current ? "page" : undefined}
                data-cmd-idx={idx}
                className={`city-cmd-item${selected ? " active" : ""}${current ? " current" : ""}`}
                onPointerEnter={() => {
                  actions.setActive(idx);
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
                <span className="city-cmd-item-title">{item.title}</span>
                {current ? <span className="city-cmd-badge">{t("Current")}</span> : <span className="city-cmd-path">{item.path}</span>}
              </button>
            );
          })
        )}
      </div>
      <div className="city-cmd-foot">
        <span>{t("↑↓ Navigate · ↵ Open · Esc Close")}</span>
        <kbd className="city-cmd-kbd">{shortcut}</kbd>
      </div>
    </Sheet>
  );
}
