import { Icon } from "@pol/ui-kit/figures";
import type { Sketch, SketchBox } from "@pol/ui-theme";
import type { KeyboardEvent, ReactNode } from "react";
import { type HallProps, savePreference, tHall } from "./kit.ts";
import { section } from "./section.tsx";

export function ThemesPane({ useThemes, chooseTheme, t, toast }: HallProps): ReactNode {
  const list = useThemes((themes) => themes.list);
  const chosen = useThemes((themes) => themes.chosen);
  const hasChosen = list.some((theme) => theme.id === chosen);
  const step = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (list.length === 0) return;
    let next = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % list.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + list.length) % list.length;
    else return;
    event.preventDefault();
    const target = list[next];
    if (!target) return;
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    buttons?.[next]?.focus();
    savePreference(chooseTheme(target.id), toast);
  };
  return (
    <>
      <div className="hl-themes" role="radiogroup" aria-label={t("Theme")}>
        {list.map((theme, index) => {
          const on = theme.id === chosen;
          const tabIndex = hasChosen ? (on ? 0 : -1) : index === 0 ? 0 : -1;
          return (
            /* biome-ignore lint/a11y/useSemanticElements: custom visual radio card with roving keyboard focus */
            <button
              key={theme.id}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={tabIndex}
              className="hl-theme"
              onClick={() => savePreference(chooseTheme(theme.id), toast)}
              onKeyDown={(event) => step(event, index)}
            >
              <span className="hl-sketch-stage">
                <Drawn sketch={theme.sketch} on="phone" />
                <Drawn sketch={theme.sketch} on="computer" />
              </span>
              <span className="hl-theme-foot">
                <b className="hl-theme-name">{theme.title}</b>
                <span className="hl-pick" aria-hidden="true">
                  {on ? <Icon name="i-check" /> : null}
                </span>
              </span>
            </button>
          );
        })}
      </div>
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
  readonly focal: boolean;
}

const cellsOf = (boxes: readonly SketchBox[]): readonly Cell[] =>
  boxes.flatMap(([x, y, w, h, cols = 1, rows = 1], index) => {
    const icon = cols * rows > 1;
    const focal = index === 0 && !icon;
    return Array.from({ length: cols * rows }, (_, at) => ({
      x: x + (at % cols) * (w / cols) + (icon ? 0.5 : 0),
      y: y + Math.floor(at / cols) * (h / rows) + (icon ? 0.5 : 0),
      w: w / cols - (icon ? 1 : 0),
      h: h / rows - (icon ? 1 : 0),
      icon,
      focal,
    }));
  });

function Drawn({ sketch, on }: { readonly sketch: Sketch | undefined; readonly on: keyof typeof SCREENS }): ReactNode {
  const [w, h] = SCREENS[on];
  return (
    <svg className={`hl-sketch ${on}`} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <rect className="screen" x="0.75" y="0.75" width={w - 1.5} height={h - 1.5} rx="4.5" />
      {cellsOf(sketch?.[on] ?? []).map((cell) => (
        <rect
          key={`${cell.x}:${cell.y}`}
          className={cell.focal ? "focal" : undefined}
          x={cell.x}
          y={cell.y}
          width={cell.w}
          height={cell.h}
          rx={cell.icon ? 0.8 : 1.8}
        />
      ))}
    </svg>
  );
}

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
  Peek({ useThemes }) {
    return useThemes((themes) => themes.list.find((one) => one.id === themes.chosen)?.title ?? null);
  },
  visible: ({ devMode, list }) => devMode === true && list.length > 1,
});
