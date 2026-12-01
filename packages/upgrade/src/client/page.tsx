import type { MainProps } from "@pol/ui";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import type { CSSProperties, ReactNode } from "react";
import "./upgrade.css";

interface PageProps {
  readonly title: string;
  readonly back: { readonly label: string; readonly go: () => void };
  readonly stepBack?: boolean;
  readonly mark?: ReactNode;
  readonly renderFactorySlot?: MainProps<object>["renderFactorySlot"];
  readonly children?: ReactNode;
}

export function Page({ title, back, mark, renderFactorySlot, children }: PageProps): ReactNode {
  const actions = mark ? <span className="upg-barslot">{mark}</span> : undefined;
  const plain = <PageBar title={title} picture={<Picture art="seal" />} back={back} {...(actions ? { actions } : {})} />;
  const bar =
    renderFactorySlot?.(
      "city.bar",
      {
        title,
        picture: { art: "seal" },
        goBack: back.go,
        backLabel: back.label,
        flow: true,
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
