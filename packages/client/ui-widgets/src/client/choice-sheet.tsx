import { Sheet } from "@pol/ui-kit/sheet";
import type { ReactNode } from "react";
import type { WidgetOffer, WidgetOption } from "../model.ts";
import type { Say } from "./page.tsx";
import "./choice-sheet.css";

interface ChoiceSheetProps {
  readonly widget: WidgetOffer | undefined;
  readonly options: readonly WidgetOption[];
  readonly preview: ReactNode;
  readonly wide: boolean;
  readonly close: () => void;
  readonly choose: (value: string) => void;
  readonly closeLabel: string;
  readonly t: Say;
}

/**
 * 编辑小组件, as iPhone's Edit Widget is: the widget as it stands on the home (`preview`), drawn again as soon as the
 * person picks, and under it its app's question with one row for each of its options, the one it shows checked. One it
 * was never set to, or set to an option its app no longer has, shows the first. `choose` keeps the option picked.
 */
export function ChoiceSheet({ widget, options, preview, wide, close, choose, closeLabel, t }: ChoiceSheetProps): ReactNode {
  const shown = options.find((one) => one.value === widget?.choice) ?? options[0];
  return (
    <Sheet
      open={widget !== undefined}
      onOpenChange={(now) => {
        if (!now) close();
      }}
      title={widget?.name ?? ""}
      description={widget?.what() ?? ""}
      closeLabel={closeLabel}
      className={wide ? "choice-sheet choice-sheet-wide" : "choice-sheet"}
      onOpenAutoFocus={stayOnSheet}
    >
      <div className="choice-preview" data-shape={widget?.shape} inert>
        {preview}
      </div>
      {widget?.choose && options.length > 0 ? (
        <fieldset className="choice-rows">
          <legend>{widget.choose.question()}</legend>
          {options.map((one) => (
            <label key={one.value} className="choice-row">
              <input
                type="radio"
                name={`choice:${widget.id}`}
                value={one.value}
                checked={one === shown}
                onChange={() => choose(one.value)}
              />
              <span className="choice-text">
                <span className="choice-label">{one.label}</span>
                {one.note ? <span className="choice-note">{one.note}</span> : null}
              </span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="choice-none">{t("Nothing to choose yet")}</p>
      )}
    </Sheet>
  );
}

const stayOnSheet = (event: Event): void => {
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
};
