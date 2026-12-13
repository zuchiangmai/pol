import { s } from "@pol/app-kit";
import { ConfigValidationError, readTerminalConfigText, writeTerminalConfigText } from "@pol/command/config-store";
import type { Context } from "cordis";

export const name = "terminal-preferences";
export const inject = ["nodeStorage"];

const themes = ["default", "mono"] as const;
const themeSchema = s.oneOf(...themes);
const settings = s.object({ language: s.text(128), theme: themeSchema });

function supported(tag: string): boolean {
  if (tag === "auto") return true;
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([tag]).length > 0;
  } catch {
    return false;
  }
}

export function terminalPreferences(dir: string) {
  const raw = readTerminalConfigText(dir);
  let saved: unknown;
  try {
    saved = raw === undefined ? { language: "auto", theme: "default" } : JSON.parse(raw);
  } catch {
    throw new ConfigValidationError("Malformed JSON in terminal.json.");
  }
  if (!settings.is(saved) || !supported(saved.language)) throw new ConfigValidationError("Invalid language or theme in terminal.json.");
  const { language, theme } = saved;
  return { language, theme };
}

export function apply(ctx: Context) {
  const dir = ctx.nodeStorage.dir;
  const write = (change: Partial<ReturnType<typeof terminalPreferences>>) => {
    const next = { ...terminalPreferences(dir), ...change };
    writeTerminalConfigText(dir, `${JSON.stringify(next)}\n`);
    return true;
  };
  ctx.provide("hallPreferences", {
    read() {
      const { language, theme } = terminalPreferences(dir);
      const effectiveLanguage = new Intl.DateTimeFormat(language === "auto" ? undefined : language).resolvedOptions().locale;
      return { target: "terminal", languageUse: "dates", language, effectiveLanguage, theme, themes, storage: "unavailable" };
    },
    chooseLanguage: (language) => supported(language) && write({ language }),
    chooseTheme: (theme) => (themeSchema.is(theme) && write({ theme }) ? theme : undefined),
  } satisfies Context["hallPreferences"]);
}
