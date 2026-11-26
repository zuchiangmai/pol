// The city's three parts other pages draw, each a dsh Component Factory
// (client/index.ts registers them; @pol/ui dsh.ts declares them): a page
// draws one with `renderFactorySlot(name, props)` and needs nothing of the
// city's itself.
//
// - city.bar: a page's bar, the parts library's PageBar: the way back (to
//   the desktop, or one step back when the page was opened from another of
//   the shell's pages), the page's picture and its name, what the page does
//   most when it gives it (`actions`, at the right), and in the place at its
//   end the word that says how the way to the city stands. No city's mark:
//   only the desktop switches cities (city.button).
// - city.line: the line under a page's bar.
// - city.button: the desktop's city button: the city's sigil and name, 参观
//   or 待准入 while the person is not a resident, the word, and the arrow
//   that says it opens something.

import type { FactoryProps } from "@pol/ui";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { BarActions, PageBar } from "@pol/ui-kit/page-bar";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { type ReactNode, useEffect, useState } from "react";
import type { BarPicture } from "../model.ts";
import { BarImage, BarWord, ClosedNote, Line, useWordPress, Word } from "./parts.tsx";

interface SwitchItem {
  readonly key: string;
  readonly appName?: string;
  readonly title: string;
  readonly path: string;
  readonly picture: BarPicture;
}

const SETTINGS_MARK = { icon: "i-gear", color: "blue" } as const;
const PASSPORT_MARK = { icon: "p-passport", color: "blue" } as const;

export function CitySwitcher({
  title,
  picture,
  named = true,
  compact = false,
  useSwitchApps,
  useCity,
  usePanelInfo,
  go,
  preload,
  words,
  t,
}: FactoryProps<"city.switcher">): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false);
  const path = usePanelInfo((info) => info.path);
  const did = useCity((c) => c.did);
  const name = useCity((c) => c.name) || t("本城");
  const loaded = useCity((c) => c.loaded);
  const resident = useCity((c) => c.resident);
  const roles = useCity((c) => c.roles);
  const installed = useSwitchApps((list) => list);

  useEffect(() => {
    void path;
    setMenuOpen(false);
  }, [path]);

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
    });
  }
  if (!items.some((i) => i.path === "/passport")) {
    items.push({ key: "passport", title: words.passport("护照"), path: "/passport", picture: { app: PASSPORT_MARK } });
  }
  if (!items.some((i) => i.path === "/settings")) {
    items.push({ key: "settings", title: words.kiln("设置"), path: "/settings", picture: { app: SETTINGS_MARK } });
  }

  const isCurrent = (itemPath: string): boolean => {
    if (itemPath === "/settings") {
      return path === "/settings" || path.startsWith("/settings/");
    }
    return path === itemPath || path.startsWith(`${itemPath}/`);
  };
  const jump = (target: string): void => {
    setMenuOpen(false);
    go(target);
  };

  const pillClass = `${menuOpen ? "city-switch open" : "city-switch"}${compact ? " compact" : ""}`;

  return (
    <div className="city-switch-wrap">
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          <button type="button" className={pillClass} title={t("切换应用")}>
            <BarImage picture={picture} title={named && !compact ? undefined : title} />
            {compact ? null : named ? <h1 className="city-switch-title">{title}</h1> : <span className="city-switch-title">{title}</span>}
            <i className="city-switch-chev" aria-hidden="true">
              <Icon name="i-down" />
            </i>
          </button>
        </PopoverTrigger>
        <PopoverContent className="city-switch-pop" align="start" sideOffset={8} collisionPadding={12} aria-label={t("切换应用")}>
          <button type="button" className="city-switch-home" onClick={() => jump("/")}>
            <i className="city-sig">
              <Sigil value={did} size={24} />
            </i>
            <span className="city-switch-home-label">{t("回到 {name} 桌面", { name })}</span>
            <span className="city-switch-go" aria-hidden="true">
              ↗
            </span>
          </button>
          <div className="city-switch-label">{t("直接切换到其他应用")}</div>
          <div className="city-switch-grid">
            {items.map((item) => {
              const current = isCurrent(item.path);
              const warm = item.appName ? () => preload?.(item.appName as string) : undefined;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-current={current ? "page" : undefined}
                  className={current ? "city-switch-app on" : "city-switch-app"}
                  onPointerEnter={warm}
                  onFocus={warm}
                  onClick={() => (current ? setMenuOpen(false) : jump(item.path))}
                >
                  <BarImage picture={item.picture} title={undefined} />
                  <span>{item.title}</span>
                </button>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * The app switcher a page puts in its own bar (city.switcher), and after it the line a closed city shows (ClosedNote):
 * every page that does not draw city.bar draws this, so the shell says it once on every page.
 */
export function CitySwitcherPart(props: FactoryProps<"city.switcher">): ReactNode {
  return (
    <>
      <CitySwitcher {...props} />
      <ClosedNote useCity={props.useCity} t={props.t} />
    </>
  );
}

export function CityBar(props: FactoryProps<"city.bar">): ReactNode {
  const { title, picture, named = true, goBack: pageBack, actions, useMark, usePanelInfo, useCity, need, back, words, t } = props;
  const note = <ClosedNote useCity={useCity} t={t} />;
  const fromShell = usePanelInfo((info) => info.from !== undefined);
  if (pageBack !== undefined && pageBack !== false) {
    const backLabel = typeof pageBack === "function" || fromShell ? words.os("返回") : words.os("返回桌面");
    const onBack = typeof pageBack === "function" ? pageBack : back;
    return (
      <PageBar
        title={title}
        picture={<BarImage picture={picture} title={named ? undefined : title} />}
        named={named}
        back={{ label: backLabel, go: onBack }}
        actions={actions}
        note={note}
        city={<BarWord useMark={useMark} need={need} />}
      />
    );
  }
  // The page's actions where PageBar puts them: at the right, before the city's word.
  return (
    <div className="v2bar">
      <CitySwitcher {...props} />
      {note}
      {actions ? <BarActions>{actions}</BarActions> : null}
      <BarWord useMark={useMark} need={need} />
    </div>
  );
}

export function CityLine({ useMark }: FactoryProps<"city.line">): ReactNode {
  const line = useMark((m) => m.line);
  return <Line line={line} />;
}

export function CityButton({ useMark, useSheet, useCity, open, need, words, t }: FactoryProps<"city.button">): ReactNode {
  const did = useCity((c) => c.did);
  const name = useCity((c) => c.name) || t("本城");
  const expanded = useSheet((s) => s.open);
  const visit = useMark((m) => m.visit);
  const word = useMark((m) => m.word);
  const flow = useMark((m) => m.line?.flow);
  const told = useMark((m) => m.line?.text ?? "");
  const { box, press } = useWordPress(word, need, open);
  // What the line would say under a page's bar is said under the city's name here, after the word: the desktop has no
  // line. The row is there only while it says something, inside the button's own height: it moves nothing around it.
  const said = (word !== undefined && word.tone !== "dot") || told !== "";
  return (
    <button
      type="button"
      className={expanded ? "city-btn open" : "city-btn"}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      title={t("本城")}
      onClick={press}
      data-flow={flow}
    >
      <i className="city-sig">
        <Sigil value={did} size={28} />
      </i>
      <span className="city-name">{name}</span>
      <span className="city-visit" hidden={visit === undefined}>
        {visit === "waiting" ? words.os("待准入") : words.os("参观")}
      </span>
      <i className="chev">
        <Icon name="i-down" />
        <i className="city-fresh" hidden={word?.tone !== "dot"} />
      </i>
      <span className={said ? "city-sub said" : "city-sub"}>
        <i className="city-way" aria-hidden="true" />
        <Word ref={box} word={word} words={words} />
        {told === "" ? null : <span className="city-told">{told}</span>}
      </span>
    </button>
  );
}
