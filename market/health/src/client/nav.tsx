import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Chevron } from "@pol/ui-kit/chevron";
import { BedDouble, Ellipsis, History, Layers, LayoutDashboard, MessageCircle, Utensils } from "lucide-react";
import { type ReactNode, useContext } from "react";
import { DEVICES, deviceTitle, type Kind } from "./devices/registry.tsx";
import { LiveCtx } from "./parts.tsx";

const t = domain("health");

type At = "home" | "chat" | "more";
const NAV: { id: At; path: string; icon: ReactNode }[] = [
  { id: "home", path: "health", icon: <LayoutDashboard /> },
  { id: "chat", path: "health/chat", icon: <MessageCircle /> },
  { id: "more", path: "health/more", icon: <Ellipsis /> },
];
const navLabel = (id: At) => (id === "home" ? t("Dashboard") : id === "chat" ? t("Assistant") : t("More"));

export function Tabs({ at, go }: { at: At | null; go: (path: string) => void }) {
  return (
    <div className="h-tabs">
      <nav aria-label={t("Navigation")}>
        {NAV.map((n) => (
          <Button key={n.id} variant="ghost" className="h-tab" aria-current={at === n.id ? "page" : undefined} onClick={() => go(n.path)}>
            {n.icon}
            <span>{navLabel(n.id)}</span>
          </Button>
        ))}
      </nav>
    </div>
  );
}

type Here = At | "all" | "room" | "meals" | Kind | null;

interface NavRoom {
  room: string;
  name: string;
}

export function SideNav({
  here,
  go,
  room = null,
  roomPast = false,
  roomKnown = true,
  meals = false,
  reports = [],
}: {
  here: Here;
  go: (path: string) => void;
  room?: NavRoom | null;
  roomPast?: boolean;
  roomKnown?: boolean;
  meals?: boolean;
  reports?: readonly Kind[];
}) {
  const live = useContext(LiveCtx);
  const item = (id: Here, path: string, icon: ReactNode, label: string, note?: string) => (
    <Button key={path} variant="ghost" className="h-side-i" aria-current={here === id ? "page" : undefined} onClick={() => go(path)}>
      {icon}
      <span className="h-side-l" title={label}>
        {label}
      </span>
      {note ? (
        <small className="h-side-n">
          <span className="visually-hidden">, </span>
          {note}
        </small>
      ) : null}
    </Button>
  );
  const top = NAV.filter((n) => n.id !== "more");
  const more = NAV.find((n) => n.id === "more");
  return (
    <nav className="h-side" aria-label={t("Navigation")}>
      <div className="h-side-top">
        {live?.switcher ?? (
          <>
            <button type="button" className="home" data-home aria-label={t("Home")}>
              <Chevron />
            </button>
            <p className="h-side-t">{t("PhysiMind")}</p>
          </>
        )}
      </div>
      {top.map((n) => item(n.id, n.path, n.icon, navLabel(n.id)))}
      {item("all", "health/all", <Layers />, t("All Data"))}
      {meals ? item("meals", "health/meals", <Utensils />, t("Healthy Meals")) : null}
      {roomKnown ? <p className="h-side-g">{t("Sleep Room")}</p> : null}
      {!roomKnown
        ? null
        : room
          ? item("room", "health/sleep-room/stay", <BedDouble />, room.name, t("Checked in"))
          : roomPast
            ? item("room", "health/sleep-room/history", <History />, t("Stay History"))
            : item("room", "health/sleep-room", <BedDouble />, t("About the Sleep Room"))}
      {reports.length ? (
        <>
          <p className="h-side-g">{t("Reports")}</p>
          {reports.map((kind) => item(kind, `health/${kind}`, DEVICES[kind].icon, deviceTitle(kind)))}
        </>
      ) : null}
      <span className="h-side-sp" />
      {more ? item(more.id, more.path, more.icon, navLabel(more.id)) : null}
    </nav>
  );
}
