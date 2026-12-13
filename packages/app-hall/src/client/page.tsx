import { Icon, PersonAvatar } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { type CSSProperties, type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import { type HallSectionOwner, HOME } from "../model.ts";
import type { ShellProps } from "./kit.ts";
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
  const sectionTitle = useSections((sections) => sections.get(first));
  const at = first === "me" || sectionTitle !== undefined ? first : "";
  const shown = at || "me";
  const heading = sectionTitle ?? t("Identity");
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

  const profile = shown === "me" ? inner : "";
  const meOwner = useMemo<HallSectionOwner>(() => ({ section: "me", place: "pane", sub: profile, home: HOME }), [profile]);
  const navOwner = useMemo<HallSectionOwner>(
    () => ({ section: shown, place: "nav", home: HOME, ...(at ? { sub: inner } : {}) }),
    [at, shown, inner],
  );
  const paneOwner = useMemo<HallSectionOwner>(() => ({ section: shown, place: "pane", sub: inner, home: HOME }), [shown, inner]);
  const body = shown === "me" ? null : renderSlot("hall.section", paneOwner);
  const title = words.kiln("Settings");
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
            <Nav {...props} shown={shown} replacePeer={at !== ""} navOwner={navOwner} />
          </aside>
          <main className="hl-main" ref={main}>
            <header className={`hl-head${inner ? " deep" : ""}`}>
              <h2>{heading}</h2>
            </header>
            <section className={`hl-sec${shown === "me" ? " on" : ""}`}>{renderSlot("hall.section", meOwner)}</section>
            {body ? <section className="hl-sec on">{body}</section> : null}
          </main>
        </div>
      </div>
    </div>
  );
}

function Nav({
  useMe,
  useName,
  useAvatar,
  useFile,
  renderSlot,
  t,
  shown,
  replacePeer,
  navOwner,
}: ShellProps & {
  readonly shown: string;
  readonly replacePeer: boolean;
  readonly navOwner: HallSectionOwner;
}): ReactNode {
  const did = useMe((m) => m.did) ?? "";
  const name = useName(did);
  const avatar = useAvatar(did, (a) => a);
  const replaceAttr = replacePeer ? { "data-replace": "" } : {};
  return (
    <nav className="hl-nav">
      <a className={`hl-me${shown === "me" ? " on" : ""}`} href={`${HOME}/me`} {...replaceAttr}>
        <span>
          <PersonAvatar did={did} avatar={did ? avatar : undefined} useFile={useFile} size={48} />
        </span>
        <span className="grow">
          <b>{did ? name : ""}</b>
          <span>{t("Recovery and devices")}</span>
        </span>
        <i className="hl-go">›</i>
      </a>
      <div className="hl-group">{renderSlot("hall.section", navOwner)}</div>
      {renderSlot("hall.controls", {})}
    </nav>
  );
}
