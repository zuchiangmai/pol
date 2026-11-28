// The frame every identity page stands in: the parts library's shell page
// (@pol/ui-kit/page-bar) under the city's bar and the city's line, which the
// city's row draws as dsh Component Factories (ui-city's city.bar: the way
// back, the seal, the page's name and the city's mark; city.line: how the way
// to the city stands). Without that row the bar is the plain one, so the page
// keeps its way back.
//
// Also what the row's registrations share (index.ts): the words of V0.2's
// domains the pages say beside the identity's own (`t`, pol-identity), bound
// by the locale so their translations apply; and the way back.

import type { RegistrationStatus } from "@pol/device";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { backTitle } from "@pol/ui/helpers";
import { PageBar, Picture, ShellPage } from "@pol/ui-kit/page-bar";
import type { PanelInfo } from "@pol/ui-layout";
import type { ReactNode } from "react";
import "./identity.css";

/** One domain's words, as the locale binds it: a source sentence in, the person's words out. */
export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

/** The V0.2 domains whose sentences the identity pages say, and the shell's own (pol-shell). */
export interface Words {
  readonly kernel: Say;
  readonly identity: Say;
  readonly hall: Say;
  readonly kiln: Say;
  readonly health: Say;
  readonly "pol-shell": Say;
}

/** What every identity page is handed beside its own: the way back, whether inside an embedded WebView, and the words. */
export interface Chrome {
  /** One step back when the page was opened from another of the shell's pages, else the desktop (ctx.layout back). */
  readonly back: () => void;
  readonly words: Words;
  /** True when the page runs inside an in-app WebView (such as WeChat) isolated from the system browser. */
  readonly embedded?: boolean;
}

/** Notice shown on onboarding screens when opened inside an isolated in-app WebView such as WeChat. */
export function EmbeddedNote({ t }: { readonly t: Say }): ReactNode {
  return (
    <div className="id-note">
      <b>{t("建议在系统浏览器中打开")}</b>
      <p>
        {t(
          "当前在微信等应用内置浏览器中打开，创建的身份无法与 Safari / Chrome 互通，恢复单图片也可能无法下载。请点右上角菜单选择在浏览器中打开。",
        )}
      </p>
    </div>
  );
}

/**
 * What a button that needs the city's answer is given: it is off while the city cannot be reached and says so (the
 * standard kit's useLink, `needsCity`), and while the directory has lost the identity on this device it asks for the
 * recovery key instead (ctx.registration).
 */
// A type, not an interface: a registration's hooks are read as a record of sources.
export type NetHooks = {
  readonly registration: Source<RegistrationStatus>;
};
export interface Net {
  /** Asks for the recovery key, to register the identity again (ctx.registration need). */
  readonly need: () => void;
}

/** A button's words while it needs the city's answer: ` · 要联网` after them while the city cannot be reached. */
export const needsCity = (label: string, down: boolean, words: Words): string =>
  down ? `${label} · ${words["pol-shell"]("要联网")}` : label;

/** The city's name as the pages say it: 本城 while it has none. */
export const cityName = (name: string, words: Words): string => name || words["pol-shell"]("本城");

export interface IdentityPageProps {
  readonly title: string;
  /** The standard kit's way to draw a component factory (dsh), for the city's bar and line. */
  readonly renderFactorySlot: MainProps<object>["renderFactorySlot"];
  readonly usePanelInfo: SourceHook<PanelInfo>;
  readonly back: () => void;
  /** Optional in-page step-back override for multi-step screens within the same address. */
  readonly onStepBack?: (() => void) | undefined;
  readonly children?: ReactNode;
}

export function IdentityPage({ title, renderFactorySlot, usePanelInfo, back, onStepBack, children }: IdentityPageProps): ReactNode {
  const label = usePanelInfo((info) => backTitle(info));
  const plain = <PageBar title={title} picture={<Picture art="seal" />} back={{ label, go: onStepBack ?? back }} />;
  return (
    <ShellPage
      bar={renderFactorySlot("city.bar", { title, picture: { art: "seal" }, goBack: onStepBack ?? true }, { fallback: plain })}
      line={renderFactorySlot("city.line", {})}
    >
      {children}
    </ShellPage>
  );
}
