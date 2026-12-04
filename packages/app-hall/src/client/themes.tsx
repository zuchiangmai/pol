import { Icon } from "@pol/ui-kit/figures";
import type { ReactNode } from "react";
import type { HallProps } from "./kit.ts";

/** 外观: the themes the page is offered, each with what it is like; picking one changes the page at once. */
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
                <span className="grow">
                  <b>{theme.title}</b>
                  <span className="meta">{theme.about}</span>
                </span>
                {on ? <Icon name="i-check" /> : null}
              </button>
            </li>
          );
        })}
      </ul>
      <p className="meta hl-note">{t("A theme changes how the whole page looks and how you move around it. It applies on this device.")}</p>
    </>
  );
}
