import { domain } from "@pol/locale/words";
import { Icon } from "@pol/ui-kit/figures";
import type { Sketch, SketchBox } from "@pol/ui-theme";
import type { ReactNode } from "react";
import { type HallProps, savePreference } from "./kit.ts";
import { section } from "./section.tsx";

export function ThemesPane({ useThemes, chooseTheme, t, toast }: HallProps): ReactNode {
  const list = useThemes((themes) => themes.list);
  const chosen = useThemes((themes) => themes.chosen);
  return (
    <>
      <ul className="plain set hl-rows hl-themes" aria-label={t("Theme")}>
        {list.map((theme) => {
          const on = theme.id === chosen;
          return (
            <li key={theme.id}>
              <button type="button" aria-pressed={on} className="hl-theme" onClick={() => savePreference(chooseTheme(theme.id), toast)}>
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

const tHall = domain("hall");

export const plugin = section({
  id: "theme",
  order: 3,
  label: () => tHall("Theme"),
  color: "#1F6F6B",
  icon: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" />
    </>
  ),
  Pane: ThemesPane,
  visible: ({ devMode, list }) => devMode === true && list.length > 1,
});
