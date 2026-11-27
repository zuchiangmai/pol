// A page of the guide under the shell's own bar: the way back, the seal that
// stands for identity, the page's name; and, once the person has an identity
// here, their mark at the end. The markup and class names are those of the
// shell's page bar (@pol/ui-kit page-bar.css: `.v2page`, `.v2bar`), so its
// styles apply.

import type { MainProps } from "@pol/ui";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import type { CSSProperties, ReactNode } from "react";
import "./upgrade.css";

export interface PageProps {
  /** The page's name in the bar. */
  readonly title: string;
  /** The bar's way back: what it says it does, and doing it. */
  readonly back: { readonly label: string; readonly go: () => void };
  /** True when the way back steps within an onboarding or login flow rather than returning to the desktop. */
  readonly stepBack?: boolean;
  /** The person's mark, at the end of the bar. */
  readonly mark?: ReactNode;
  readonly renderFactorySlot?: MainProps<object>["renderFactorySlot"];
  readonly children?: ReactNode;
}

export function Page({ title, back, stepBack = false, mark, renderFactorySlot, children }: PageProps): ReactNode {
  const actions = mark ? <span className="upg-barslot">{mark}</span> : undefined;
  const plain = <PageBar title={title} picture={<Picture art="seal" />} back={back} {...(actions ? { actions } : {})} />;
  const bar =
    renderFactorySlot?.(
      "city.bar",
      {
        title,
        picture: { art: "seal" },
        goBack: stepBack ? back.go : true,
        ...(actions ? { actions } : {}),
      },
      { fallback: plain },
    ) ?? plain;
  const line = renderFactorySlot?.("city.line", {}) ?? null;
  return (
    <div className="frame">
      <div className="v2page upg">
        {bar}
        {line}
        <div className="body">{children}</div>
      </div>
    </div>
  );
}

/** The class and place of something that comes in after what is before it on its screen: the `i`-th. */
export function enter(i: number, className = ""): { className: string; style: CSSProperties } {
  return { className: className === "" ? "upg-in" : `${className} upg-in`, style: { "--upg-i": i } as CSSProperties };
}
