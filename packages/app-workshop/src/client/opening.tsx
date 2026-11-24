// The page that stands at an uninstalled app's deep link (OPENING_PAGE in `main`):
// while the workshop resolves and mounts the app on demand, it says `正在打开…`;
// for a resident's app that asks to sign records as the person, it shows the app's
// card and a one-tap `打开` button right at the deep link without leaving the URL.

import { SHIPPED_APPS } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { backTitle, fmt, v02AppTitle } from "@pol/ui/helpers";
import { PageBar, Picture, ShellPage } from "@pol/ui-kit/page-bar";
import { EmptyState, PageSkeleton } from "@pol/ui-kit/page-state";
import type { ReactNode } from "react";
import type { LinkOpen } from "../model.ts";
import { addressOf, pageOf } from "./address.ts";
import { AppIcon, Err } from "./parts.tsx";
import { type Say, serviceTitle, summaryOf, titleOf } from "./words.tsx";
import "@pol/ui-kit/kiln.css";
import "./workshop.css";

export type OpeningView = { readonly status: "opening" } | Exclude<LinkOpen, { readonly status: "installed" }>;

export interface OpeningFace {
  readonly hooks: {
    readonly state: Source<OpeningView>;
  };
  readonly say: Say;
  readonly back: () => void;
  readonly install: (id: string) => Promise<void>;
}

export type OpeningProps = MainProps<OpeningFace, "pol-workshop">;

export function OpeningPage({ useState: useOpening, usePanelInfo, renderFactorySlot, say, t, back, go, install }: OpeningProps): ReactNode {
  const view = useOpening((s) => s);
  const missing = usePanelInfo((info) => info.missing);
  const backLabel = usePanelInfo((info) => backTitle(info));
  const tOs = say("os");
  const tKiln = say("kiln");
  const rawName = missing?.kind === "app" ? missing.name : "";
  const rawTitle = missing?.kind === "app" ? missing.title : "";
  const listing = view.status === "confirm" || view.status === "blocked" ? view.listing : undefined;
  const title = listing
    ? titleOf(say, listing)
    : rawName
      ? SHIPPED_APPS.has(rawName)
        ? v02AppTitle(rawName)
        : rawTitle || rawName
      : tKiln("工坊");
  const plain = <PageBar title={title} picture={<Picture art="stoa" ground="kiln" />} back={{ label: backLabel, go: back }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "stoa", ground: "kiln" }, goBack: true }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});

  if (view.status === "opening") {
    return (
      <ShellPage bar={bar} line={line}>
        <PageSkeleton label={title} />
      </ShellPage>
    );
  }

  if (view.status === "confirm") {
    const { listing: l } = view;
    return (
      <ShellPage bar={bar} line={line}>
        <div className="ws-page">
          <div className="hero">
            <AppIcon app={l} size="xl" />
            <div className="name">
              <h3>{titleOf(say, l)}</h3>
              <div className="tagline">{summaryOf(say, l)}</div>
            </div>
            <div className="acts">
              <button type="button" className="btn accent lg" onClick={() => void install(l.id)}>
                {tKiln("打开", { $ctx: "按钮：打开这个应用" })}
              </button>
              <a className="btn ghost lg" href={addressOf(pageOf(l))}>
                {tOs("前往工坊")}
              </a>
            </div>
          </div>
        </div>
      </ShellPage>
    );
  }

  if (view.status === "blocked") {
    const services = fmt.list(view.missingServices.map((s) => serviceTitle(say, s)));
    return (
      <ShellPage bar={bar} line={line}>
        <Err text={t("本城未加载{services}", { services })} />
        <div className="acts">
          <button type="button" className="btn primary" onClick={() => go("/")}>
            {tOs("返回桌面")}
          </button>
        </div>
      </ShellPage>
    );
  }

  if (view.status === "unreachable") {
    return (
      <ShellPage bar={bar} line={line}>
        <Err text={say("pol-said")("无法连接到本城。这一步需要联网。")} />
        <div className="acts">
          <button type="button" className="btn primary" onClick={() => go("/")}>
            {tOs("返回桌面")}
          </button>
        </div>
      </ShellPage>
    );
  }

  return (
    <ShellPage bar={bar} line={line}>
      <EmptyState
        title={tKiln("工坊中没有此应用")}
        action={
          <>
            <button type="button" className="btn primary" onClick={() => go("/")}>
              {tOs("返回桌面")}
            </button>
            <button type="button" className="btn" onClick={() => go("/workshop")}>
              {tOs("前往工坊")}
            </button>
          </>
        }
      />
    </ShellPage>
  );
}
