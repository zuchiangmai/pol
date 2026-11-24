// A page of the guide under the shell's own bar: the way back, the seal that
// stands for identity, the page's name; and, once the person has an identity
// here, their mark at the end. The markup and class names are those of the
// shell's page bar (@pol/ui-kit page-bar.css: `.v2page`, `.v2bar`), so its
// styles apply.

import { Icon } from "@pol/ui-kit/tree";
import type { CSSProperties, ReactNode } from "react";
import "@pol/ui-kit/kiln.css";
import "@pol/ui-kit/page-bar.css";
import "./upgrade.css";

export interface PageProps {
  /** The page's name in the bar. */
  readonly title: string;
  /** The bar's way back: what it says it does, and doing it. */
  readonly back: { readonly label: string; readonly go: () => void };
  /** The person's mark, at the end of the bar. */
  readonly mark?: ReactNode;
  readonly children?: ReactNode;
}

export function Page({ title, back, mark, children }: PageProps): ReactNode {
  return (
    <div className="frame">
      <div className="v2page upg">
        <div className="v2bar">
          <button type="button" className="sq dark" title={back.label} aria-label={back.label} onClick={back.go}>
            <Icon name="i-left" />
          </button>
          <span className="dot p-seal">
            <Icon name="p-seal" />
          </span>
          <h1>{title}</h1>
          {mark ? <span className="upg-barslot">{mark}</span> : null}
        </div>
        <div className="body">{children}</div>
      </div>
    </div>
  );
}

/** The class and place of something that comes in after what is before it on its screen: the `i`-th. */
export function enter(i: number, className = ""): { className: string; style: CSSProperties } {
  return { className: className === "" ? "upg-in" : `${className} upg-in`, style: { "--upg-i": i } as CSSProperties };
}
