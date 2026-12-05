import type { Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import { Qr } from "@pol/ui-kit/figures";
import type {} from "@pol/ui-widgets/model";
import type { ReactNode } from "react";
import type { Booklet, VisaPage } from "../model.ts";
import "./pass.css";

/** What 护照's widget reads: the booklet, and the person's code, signed again while the home is on screen. */
export interface PassFace {
  readonly hooks: { readonly booklet: Source<Booklet>; readonly code: Source<string> };
}

type Props = EntryProps<"desk.widget", PassFace, never, "pol-passport">;
type Say = Props["t"];

type Standing = "resident" | "coordinator" | "waiting" | "visiting";

/** The person's standing in the city they are in: a resident or its coordinator, waiting to be admitted, or visiting. */
export function standingOf(pages: readonly VisaPage[]): Standing {
  const here = pages.find((page) => page.here);
  if (here?.kind === "resident") return here.coordinator ? "coordinator" : "resident";
  if (here?.kind === "waiting") return "waiting";
  return "visiting";
}

const STANDING: Readonly<Record<Standing, (t: Say) => string>> = {
  resident: (t) => t("Resident here"),
  coordinator: (t) => t("Coordinator here"),
  waiting: (t) => t("Awaiting admission"),
  visiting: (t) => t("Visiting"),
};

/** The person's passport on the home: their code to show, their name and standing, and the way to scan another's. */
export function PassportPass({ mark, name, useBooklet, useCode, t }: Props): ReactNode {
  const holder = useBooklet((booklet) => booklet.holder.name);
  const standing = useBooklet((booklet) => standingOf(booklet.pages));
  const code = useCode((text) => text);
  return (
    <div className="pp-w">
      <DeskCard>
        <a className="pp-w-qr" href="/passport#code" aria-label={t("Identity code")}>
          {code === "" ? null : <Qr value={code} />}
        </a>
        <DeskHead mark={mark} name={name} href="/passport" light />
        <b className="pp-w-name">{holder === "" ? t("Holder") : holder}</b>
        <span className="pp-w-standing">{STANDING[standing](t)}</span>
        <a className="pp-w-scan" href="/passport#scan">
          {t("Scan")}
        </a>
      </DeskCard>
    </div>
  );
}
