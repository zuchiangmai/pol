import { Icon } from "@pol/ui-kit/figures";
import type { Sketch, SketchBox } from "@pol/ui-theme";
import type { ReactNode } from "react";
import type { HallProps } from "./kit.ts";

/** 主题: the themes the page is offered, each a sketch of its home and its name; picking one changes the page at once. */
export function ThemesPane({ useThemes, chooseTheme, t }: HallProps): ReactNode {
  const list = useThemes((themes) => themes.list);
  const chosen = useThemes((themes) => themes.chosen);
  return (
    <>
      <ul className="plain set hl-rows hl-themes" aria-label={t("Theme")}>
        {list.map((theme) => {
          const on = theme.id === chosen;
          return (
            <li key={theme.id}>
              <button type="button" aria-pressed={on} className="hl-theme" onClick={() => chooseTheme(theme.id)}>
                <Drawn sketch={theme.sketch} on="phone" />
                <Drawn sketch={theme.sketch} on="computer" />
                <b>{theme.title}</b>
                <span className="hl-pick">{on ? <Icon name="i-check" /> : null}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="meta hl-note">{t("Only on this device.")}</p>
    </>
  );
}

const SCREENS = { phone: [30, 52], computer: [64, 40] } as const;

interface Cell {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly icon: boolean;
}

const cellsOf = (boxes: readonly SketchBox[]): readonly Cell[] =>
  boxes.flatMap(([x, y, w, h, cols = 1, rows = 1]) => {
    const icon = cols * rows > 1;
    return Array.from({ length: cols * rows }, (_, at) => ({
      x: x + (at % cols) * (w / cols) + (icon ? 0.5 : 0),
      y: y + Math.floor(at / cols) * (h / rows) + (icon ? 0.5 : 0),
      w: w / cols - (icon ? 1 : 0),
      h: h / rows - (icon ? 1 : 0),
      icon,
    }));
  });

function Drawn({ sketch, on }: { readonly sketch: Sketch | undefined; readonly on: keyof typeof SCREENS }): ReactNode {
  const [w, h] = SCREENS[on];
  return (
    <svg className={`hl-sketch ${on}`} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <rect className="screen" x="0.5" y="0.5" width={w - 1} height={h - 1} rx="4" />
      {cellsOf(sketch?.[on] ?? []).map((cell) => (
        <rect key={`${cell.x}:${cell.y}`} x={cell.x} y={cell.y} width={cell.w} height={cell.h} rx={cell.icon ? 0.8 : 1.6} />
      ))}
    </svg>
  );
}
