import { groundOf, markClass, markIcon } from "@pol/ui-kit/app-look";
import { Icon } from "@pol/ui-kit/figures";
import type { ReactElement } from "react";
import { DrawerIcon } from "./drawer-icon.tsx";
import { type DemosTranslator, pluginTitleOf } from "./shared.ts";
import "./app-badge.css";

export const TELEGRAM_APP_ID = "im:telegram";

interface AppMarkSpec {
  readonly icon: string;
  readonly color: string;
}

export interface PluginAppLike {
  readonly app: string;
  readonly title?: string | undefined;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
}

export interface ShellAppLike {
  readonly id?: string | undefined;
  readonly name: string;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
}

const BUILTIN_POL_APP_MARKS: Readonly<Record<string, AppMarkSpec>> = {
  archive: { icon: "p-shelves", color: "clay" },
  board: { icon: "p-pinax", color: "teal" },
  bulletin: { icon: "p-heroes", color: "green" },
  card: { icon: "p-symbolon", color: "blue" },
  clock: { icon: "p-clepsydra", color: "teal" },
  curate: { icon: "p-pinakotheke", color: "violet" },
  demos: { icon: "p-grammateus", color: "green" },
  echo: { icon: "p-echo", color: "ink" },
  embassy: { icon: "p-acropolis", color: "ink" },
  events: { icon: "p-theatre", color: "rose" },
  garden: { icon: "p-garden", color: "green" },
  hall: { icon: "i-gear", color: "blue" },
  health: { icon: "p-health", color: "teal" },
  "health-desk": { icon: "p-deskstaff", color: "clay" },
  identity: { icon: "p-seal", color: "ink" },
  live: { icon: "p-bema", color: "ink" },
  local: { icon: "p-lampas", color: "blue" },
  log: { icon: "p-stele", color: "ink" },
  notes: { icon: "p-stele", color: "ink" },
  passport: { icon: "p-passport", color: "blue" },
  plaza: { icon: "p-orchestra", color: "blue" },
  poap: { icon: "p-seal", color: "clay" },
  podcast: { icon: "p-salpinx", color: "clay" },
  "podcast-r2": { icon: "p-tablet", color: "teal" },
  post: { icon: "p-logographos", color: "blue" },
  push: { icon: "p-stoa", color: "clay" },
  role: { icon: "p-stele", color: "blue" },
  services: { icon: "i-gear", color: "blue" },
  sola: { icon: "p-layers", color: "ink" },
  spaces: { icon: "p-tholos", color: "teal" },
  upgrade: { icon: "p-seal", color: "ink" },
  vault: { icon: "p-pithos", color: "clay" },
  who: { icon: "p-kline", color: "ink" },
  workshop: { icon: "p-stoa", color: "clay" },
  zutalk: { icon: "p-stoa", color: "green" },
};

const VALID_SPRITE_ICON = /^[aip]-[a-z]+$/;

function validIcon(icon: string | undefined): string | undefined {
  return icon && VALID_SPRITE_ICON.test(icon) ? icon : undefined;
}

interface ResolvedAppBadgeMeta {
  readonly app: string;
  readonly title: string;
  readonly kind: "telegram" | "mark" | "fallback";
  readonly mark?: AppMarkSpec | undefined;
}

export function resolveAppBadgeMeta({
  app,
  icon,
  color,
  plugins,
  shellApps,
  t,
}: {
  readonly app: string;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
  readonly plugins?: readonly PluginAppLike[] | undefined;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly t?: DemosTranslator | undefined;
}): ResolvedAppBadgeMeta {
  const key = app.trim();
  if (key === TELEGRAM_APP_ID) {
    return { app: key, title: "Telegram", kind: "telegram" };
  }
  const plugin = plugins?.find((item) => item.app === key);
  const shell = shellApps?.find((item) => item.name === key || item.id === key);
  const builtin = Object.hasOwn(BUILTIN_POL_APP_MARKS, key) ? BUILTIN_POL_APP_MARKS[key] : undefined;
  const resolvedIcon = validIcon(icon) ?? validIcon(plugin?.icon) ?? validIcon(shell?.icon) ?? validIcon(builtin?.icon);
  const resolvedColor = color || plugin?.color || shell?.color || builtin?.color || "blue";
  const title = t ? pluginTitleOf(key, plugin?.title, shell?.title, t) : (plugin?.title ?? shell?.title ?? key);
  if (!resolvedIcon) {
    return { app: key, title, kind: "fallback" };
  }
  return {
    app: key,
    title,
    kind: "mark",
    mark: { icon: resolvedIcon, color: resolvedColor },
  };
}

type AppBadgeSize = "xs" | "sm" | "md" | "lg";

interface AppBadgeProps {
  readonly app: string;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
  readonly plugins?: readonly PluginAppLike[] | undefined;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly size?: AppBadgeSize | undefined;
  readonly className?: string | undefined;
}

export function AppBadge({ app, icon, color, plugins, shellApps, size = "md", className }: AppBadgeProps): ReactElement {
  const resolved = resolveAppBadgeMeta({ app, icon, color, plugins, shellApps });
  const extra = className ? ` ${className}` : "";
  if (resolved.kind === "telegram") {
    return (
      <span className={`dm-app-mark dm-app-mark-${size} dm-app-mark-telegram${extra}`} data-app-badge={resolved.app} aria-hidden="true">
        <DrawerIcon icon="telegram" />
      </span>
    );
  }
  if (resolved.kind === "mark" && resolved.mark) {
    const sprite = markIcon(resolved.mark);
    return (
      <span
        className={`dm-app-mark dm-app-mark-${size} ${markClass(resolved.mark)}${extra}`}
        style={groundOf(resolved.mark)}
        data-app-badge={resolved.app}
        data-app-icon={sprite}
        aria-hidden="true"
      >
        <Icon name={sprite} />
      </span>
    );
  }
  return (
    <span className={`dm-app-mark dm-app-mark-${size} dm-app-mark-fallback${extra}`} data-app-badge={resolved.app} aria-hidden="true">
      <DrawerIcon icon="apps" />
    </span>
  );
}
