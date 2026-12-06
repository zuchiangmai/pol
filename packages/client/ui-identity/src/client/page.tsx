import type { RegistrationStatus } from "@pol/device";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { backTitle } from "@pol/ui/helpers";
import { PageBar, Picture, ShellPage } from "@pol/ui-kit/page-bar";
import type { PanelInfo } from "@pol/ui-layout";
import type { ReactNode } from "react";
import "./identity.css";

export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export interface Words {
  readonly kernel: Say;
  readonly identity: Say;
  readonly hall: Say;
  readonly kiln: Say;
  readonly health: Say;
  readonly "pol-shell": Say;
}

export interface Chrome {
  readonly back: () => void;
  readonly words: Words;
  readonly embedded?: boolean;
}

export function EmbeddedNote({ t }: { readonly t: Say }): ReactNode {
  return (
    <div className="id-note">
      <b>{t("Open in your system browser")}</b>
      <p>
        {t(
          "You’re in an in-app browser, like the one in WeChat. An identity created here won’t carry over to Safari or Chrome, and the recovery sheet image may not download. Open the menu in the top-right corner and choose to open this page in your browser.",
        )}
      </p>
    </div>
  );
}

export type NetHooks = {
  readonly registration: Source<RegistrationStatus>;
};
export interface Net {
  readonly need: () => void;
}

export const needsCity = (label: string, down: boolean, words: Words): string =>
  down ? `${label} · ${words["pol-shell"]("needs a connection")}` : label;

export const cityName = (name: string, words: Words): string => name || words["pol-shell"]("This city");

interface IdentityPageProps {
  readonly title: string;
  readonly renderFactorySlot: MainProps<object>["renderFactorySlot"];
  readonly usePanelInfo: SourceHook<PanelInfo>;
  readonly back: () => void;
  readonly onStepBack?: (() => void) | undefined;
  readonly children?: ReactNode;
}

export function IdentityPage({ title, renderFactorySlot, usePanelInfo, back, onStepBack, children }: IdentityPageProps): ReactNode {
  const label = usePanelInfo((info) => backTitle(info));
  const plain = <PageBar title={title} picture={<Picture art="seal" />} back={{ label, go: onStepBack ?? back }} />;
  return (
    <ShellPage
      bar={renderFactorySlot(
        "city.bar",
        { title, picture: { art: "seal" }, goBack: onStepBack ?? back, ...(onStepBack ? {} : { backLabel: label }), flow: true },
        { fallback: plain },
      )}
      line={renderFactorySlot("city.line", {})}
    >
      {children}
    </ShellPage>
  );
}
