// The frame every identity page stands in: the bar (back, the page's
// picture, its name, the city's mark that opens the city's sheet) and the
// page's body under it, in the classes the shell's pages have (desk.css
// .v2page, .v2bar). Given props and nothing else: the standard kit's
// usePanelInfo (which way back is) and useCity (the city's mark and name),
// and the actions back and openCity.

import type { CityNow, SourceHook } from "@pol/ui";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import type { PanelInfo } from "@pol/ui-layout";
import { backTitle } from "@pol/ui-layout/back";
import type { ReactNode } from "react";
import "./identity.css";

/** What the bar needs: where the page is and the city, from the standard kit; going back and opening the city's sheet. */
export interface Chrome {
  readonly usePanelInfo: SourceHook<PanelInfo>;
  readonly useCity: SourceHook<CityNow>;
  /** One step back when the page was opened from another of the shell's pages, else the desktop. */
  readonly back: () => void;
  /** Opens the city's sheet: how the way to the city stands, the other cities. */
  readonly openCity: () => void;
  /** The city's name as the shell says it, 本城 while it has none. */
  readonly cityLabel: (shown: string) => string;
}

export interface IdentityPageProps extends Chrome {
  readonly title: string;
  readonly children?: ReactNode;
}

export function IdentityPage({ title, usePanelInfo, useCity, back, openCity, cityLabel, children }: IdentityPageProps): ReactNode {
  const from = usePanelInfo((info) => info.from);
  const city = useCity((now) => now.did);
  const name = cityLabel(useCity((now) => now.name));
  const way = backTitle({ from });
  return (
    <div className="v2page">
      <div className="v2bar">
        <button type="button" className="sq dark" title={way} aria-label={way} onClick={back}>
          <Icon name="i-left" />
        </button>
        <span className="dot p-seal">
          <Icon name="p-seal" />
        </span>
        <h1>{title}</h1>
        {/* The city's name is said in words a screen reader reads (an aria-label would hide what else the mark says). */}
        <button type="button" className="city-mark" title={name} onClick={openCity}>
          <i>
            <Sigil value={city} size={24} />
          </i>
          <span className="visually-hidden">{name}</span>
        </button>
      </div>
      <div className="body">{children}</div>
    </div>
  );
}
