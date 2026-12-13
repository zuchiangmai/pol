import type { Context } from "cordis";
import { type ControlProps, savePreference } from "./kit.ts";
import { Glyph } from "./page.tsx";

export function DeveloperMode({ useThemes, toast, setDeveloperMode, t }: ControlProps) {
  const devMode = useThemes((themes) => themes.devMode === true);
  return (
    <div className="hl-group hl-dev-group">
      <div className="hl-dev">
        <Glyph c="#5A636E">
          <path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 5l-4 14" />
        </Glyph>
        <span className="grow">{t("Developer mode")}</span>
        <button
          type="button"
          role="switch"
          className={`hl-switch${devMode ? " on" : ""}`}
          aria-checked={devMode}
          aria-label={t("Developer mode")}
          onClick={() => savePreference(setDeveloperMode?.(!devMode), toast)}
        >
          <i />
        </button>
      </div>
    </div>
  );
}

export const plugin = {
  name: "hall-developer",
  inject: ["slots", "hallClient"],
  apply(ctx: Context) {
    ctx.slots.inject("hall.controls", () =>
      ctx.slots.register({ name: "hall.controls", id: "developer", locale: "hall", inject: () => ctx.hallClient }, DeveloperMode),
    );
  },
};
