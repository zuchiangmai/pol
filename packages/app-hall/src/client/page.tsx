import { Icon } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { type CSSProperties, Fragment, type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import { type HallSectionOwner, HOME } from "../model.ts";
import { PROFILE, type ShellProps } from "./kit.ts";
import "@pol/ui-kit/kiln.css";
import "./hall.css";

export function Glyph({ children, c }: { readonly children: ReactNode; readonly c: string }): ReactNode {
  return (
    <i className="hl-ico" style={{ "--k": c } as CSSProperties}>
      {/* biome-ignore lint/a11y/noSvgWithoutTitle: a picture beside the section's name, which the link says; the kept screens hold it as V0.2 drew it */}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </i>
  );
}

const MARK = { icon: "i-gear", color: "blue" } as const;

export function HallPage(props: ShellProps): ReactNode {
  const { sub, renderSlot, renderFactorySlot, go, t, words, useSections } = props;
  const [first = "", ...rest] = (sub || "").split("/");
  const sections = useSections((entries) => entries);
  const ids = [...sections.keys()];
  const at = sections.get(first) ? first : "";
  const shown = at || ids.find((id) => sections.get(id)) || "";
  const title = words.kiln("Settings");
  const heading = sections.get(shown) ?? title;
  const hasProfile = sections.has(PROFILE);
  const inner = at ? rest.join("/") : "";

  const frame = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    void at;
    if (frame.current) frame.current.scrollTop = 0;
  }, [at]);
  useLayoutEffect(() => {
    void shown;
    void inner;
    if (main.current) main.current.scrollTop = 0;
  }, [shown, inner]);

  const profile = shown === PROFILE ? inner : "";
  const meOwner = useMemo<HallSectionOwner>(() => ({ section: PROFILE, place: "pane", sub: profile, home: HOME }), [profile]);
  const navOwner = useMemo<HallSectionOwner>(
    () => ({ section: shown, place: "nav", home: HOME, ...(at ? { sub: inner } : {}) }),
    [at, shown, inner],
  );
  const paneOwner = useMemo<HallSectionOwner>(() => ({ section: shown, place: "pane", sub: inner, home: HOME }), [shown, inner]);
  const body = shown && shown !== PROFILE ? renderSlot("hall.section", paneOwner, { only: shown }) : null;
  const innerParent = inner.includes("/") ? `${HOME}/${shown}/${inner.slice(0, inner.lastIndexOf("/"))}` : `${HOME}/${shown}`;
  const parentAddress = inner ? innerParent : "/settings";
  const plain = (
    <PageBar
      title={at !== "" ? heading : title}
      picture={
        <span className="dot app" style={{ "--c": "#2e6fa6", "--l": "#eaf3fb" } as CSSProperties}>
          <Icon name={MARK.icon} />
        </span>
      }
      back={
        at !== ""
          ? { label: words.os("Back"), go: () => (props.up ? props.up(parentAddress) : go(parentAddress)) }
          : { label: t("Home"), go: () => go("/") }
      }
    />
  );
  return (
    <div className="ui-root">
      <div className="frame hl-frame" ref={frame}>
        {renderFactorySlot(
          "city.bar",
          {
            title,
            picture: { app: MARK },
            ...(at !== ""
              ? {
                  subTitle: heading,
                  goBack: parentAddress,
                  ...(inner ? {} : { splitAt: 720 }),
                }
              : {}),
          },
          { fallback: plain },
        )}
        {renderFactorySlot("city.line", {})}
        <div className="hl" data-at={at}>
          <aside className="hl-side">
            <nav className="hl-nav">
              {hasProfile ? renderSlot("hall.section", navOwner, { only: PROFILE }) : null}
              <div className="hl-group">
                {ids.map((id) =>
                  id === PROFILE ? null : <Fragment key={id}>{renderSlot("hall.section", navOwner, { only: id })}</Fragment>,
                )}
              </div>
              {renderSlot("hall.controls", {})}
            </nav>
          </aside>
          {shown ? (
            <main className="hl-main" ref={main}>
              <header className={`hl-head${inner ? " deep" : ""}`}>
                <h2>{heading}</h2>
              </header>
              {hasProfile ? (
                <section className={`hl-sec${shown === PROFILE ? " on" : ""}`}>
                  {renderSlot("hall.section", meOwner, { only: PROFILE })}
                </section>
              ) : null}
              {body ? <section className="hl-sec on">{body}</section> : null}
            </main>
          ) : null}
        </div>
      </div>
    </div>
  );
}
