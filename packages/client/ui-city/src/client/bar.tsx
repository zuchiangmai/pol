import type { FactoryProps } from "@pol/ui";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { BarActions, PageBar } from "@pol/ui-kit/page-bar";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { type ReactNode, useState } from "react";
import { buildSwitchItems, isSwitchItemCurrent } from "./command.tsx";
import { BarImage, BarWord, ClosedNote, Line, useWordPress, Word } from "./parts.tsx";

export function CitySearch({ openCommand, shortcut, shortcutKeys, t }: FactoryProps<"city.search">): ReactNode {
  const label = t("Search Pol");
  return (
    <button
      type="button"
      className="city-search"
      aria-label={label}
      aria-haspopup="dialog"
      aria-keyshortcuts={shortcutKeys}
      title={label}
      onClick={openCommand}
    >
      <Icon name="i-search" />
      <kbd className="city-cmd-kbd">{shortcut}</kbd>
    </button>
  );
}

function CitySwitcher({
  title,
  picture,
  named = true,
  compact = false,
  inCapsule = false,
  useSwitchApps,
  useCity,
  usePanelInfo,
  go,
  preload,
  activate,
  openCommand,
  shortcut,
  useNavigation,
  t,
}: FactoryProps<"city.switcher"> & { readonly inCapsule?: boolean }): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false);
  const panel = usePanelInfo((info) => info);
  const path = panel.path;
  const navigation = useNavigation((items) => items);
  const [prevPath, setPrevPath] = useState(path);
  if (prevPath !== path) {
    setPrevPath(path);
    setMenuOpen(false);
  }
  const did = useCity((c) => c.did);
  const name = useCity((c) => c.name) || t("This city");
  const loaded = useCity((c) => c.loaded);
  const resident = useCity((c) => c.resident);
  const roles = useCity((c) => c.roles);
  const installed = useSwitchApps((list) => list);

  const items = buildSwitchItems(installed, loaded, resident, roles, navigation, false);
  const jump = (target: string): void => {
    setMenuOpen(false);
    go(target);
  };

  const pillClass = `${menuOpen ? "city-switch open" : "city-switch"}${compact ? " compact" : ""}${inCapsule ? " in-cap" : ""}`;
  const trigger = (
    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={pillClass} title={t("Switch App")}>
          <BarImage picture={picture} title={named && !compact ? undefined : title} />
          {compact ? null : named ? <h1 className="city-switch-title">{title}</h1> : <span className="city-switch-title">{title}</span>}
          <i className="city-switch-chev" aria-hidden="true">
            <Icon name="i-down" />
          </i>
        </button>
      </PopoverTrigger>
      <PopoverContent className="city-switch-pop" align="start" sideOffset={8} collisionPadding={12} aria-label={t("Switch App")}>
        <button type="button" className="city-switch-home" onClick={() => jump("/")}>
          <i className="city-sig">
            <Sigil value={did} size={24} />
          </i>
          <span className="city-switch-home-label">{t("Back to {name} Home", { name })}</span>
          <span className="city-switch-go" aria-hidden="true">
            ↗
          </span>
        </button>
        {openCommand ? (
          <button
            type="button"
            className="city-switch-cmd"
            onClick={() => {
              setMenuOpen(false);
              openCommand();
            }}
          >
            <Icon name="i-search" />
            <span className="city-switch-cmd-label">{t("Search Pol")}</span>
            {shortcut ? <kbd className="city-cmd-kbd">{shortcut}</kbd> : null}
          </button>
        ) : null}
        <div className="city-switch-label">{t("Switch to another app")}</div>
        <div className="city-switch-grid">
          {items.map((item) => {
            const current = isSwitchItemCurrent(panel, item);
            const warm = item.appName ? () => preload?.(item.appName as string) : undefined;
            const press = item.appName && !current ? () => (activate ?? preload)?.(item.appName as string) : undefined;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={current ? "page" : undefined}
                className={current ? "city-switch-app on" : "city-switch-app"}
                onPointerEnter={warm}
                onPointerDown={press}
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
  );

  if (inCapsule) return trigger;
  return <div className="city-switch-wrap">{trigger}</div>;
}

export function CitySwitcherPart(props: FactoryProps<"city.switcher">): ReactNode {
  return (
    <>
      <CitySwitcher {...props} />
      <ClosedNote useCity={props.useCity} t={props.t} />
    </>
  );
}

export function CityBar(props: FactoryProps<"city.bar">): ReactNode {
  const {
    title,
    subTitle,
    picture,
    named = true,
    goBack: pageBack,
    splitAt,
    backLabel: customBackLabel,
    flow = false,
    actions,
    useMark,
    useViewportWidth,
    usePanelInfo,
    useCity,
    need,
    back,
    up,
    go,
    words,
    t,
  } = props;
  const note = <ClosedNote useCity={useCity} t={t} />;
  const from = usePanelInfo((info) => info.from);
  const path = usePanelInfo((info) => info.path);
  const fromShell = from !== undefined;
  const appKeyOf = (p: string): string => (p.startsWith("/app/") ? p.split(/[/?#]/).slice(1, 3).join("/") : (p.split(/[/?#]/)[1] ?? ""));
  const crossAppCaller = from !== undefined && appKeyOf(from) !== "" && appKeyOf(from) !== appKeyOf(path);
  const vw = useViewportWidth((w) => w);
  const splitActive = splitAt !== undefined && vw >= splitAt && !crossAppCaller;
  const stepped = !splitActive && pageBack !== undefined && pageBack !== false;
  const desktopFallback = pageBack === undefined || pageBack === false || pageBack === true || pageBack === "/";
  const backLabel =
    customBackLabel ?? (typeof pageBack === "function" || fromShell || !desktopFallback ? words.os("Back") : words.os("Back to Home"));
  const onBack = typeof pageBack === "function" ? pageBack : typeof pageBack === "string" ? () => (up ? up(pageBack) : go(pageBack)) : back;
  const homeLabel = words.os("Back to Home");
  const heading = subTitle ?? title;
  const wideSelfNamed = !named && splitAt !== undefined && vw >= splitAt;
  const showSubHeading = stepped && !wideSelfNamed && (subTitle !== undefined || named);

  if (flow) {
    return (
      <PageBar
        title={heading}
        picture={<BarImage picture={picture} title={named ? undefined : title} />}
        named={named}
        back={{ label: backLabel, go: onBack }}
        actions={actions}
        note={note}
        city={<BarWord useMark={useMark} need={need} />}
      />
    );
  }

  return (
    <div className="v2bar">
      <div className={stepped ? "city-capsule sub" : "city-capsule"}>
        {stepped ? (
          <button type="button" className="city-cap-nav back" data-city-back="" title={backLabel} aria-label={backLabel} onClick={onBack}>
            <Icon name="i-left" />
          </button>
        ) : (
          <button
            type="button"
            className="city-cap-nav home"
            data-city-home=""
            title={homeLabel}
            aria-label={homeLabel}
            onClick={() => go("/")}
          >
            <Icon name="i-home" />
          </button>
        )}
        <CitySwitcher {...props} compact={stepped || !named} inCapsule />
      </div>
      {showSubHeading ? <h1 className="v2bar-title">{heading}</h1> : null}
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
  const name = useCity((c) => c.name) || t("This city");
  const expanded = useSheet((s) => s.open);
  const visit = useMark((m) => m.visit);
  const word = useMark((m) => m.word);
  const flow = useMark((m) => m.line?.flow);
  const told = useMark((m) => m.line?.text ?? "");
  const { box, press } = useWordPress(word, need, open);
  const said = (word !== undefined && word.tone !== "dot") || told !== "";
  return (
    <button
      type="button"
      className={expanded ? "city-btn open" : "city-btn"}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      title={t("This city")}
      onClick={press}
      data-flow={flow}
    >
      <i className="city-sig">
        <Sigil value={did} size={28} />
      </i>
      <span className="city-name">{name}</span>
      <span className="city-visit" hidden={visit === undefined}>
        {visit === "waiting" ? words.os("Awaiting admission") : words.os("Visiting")}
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
