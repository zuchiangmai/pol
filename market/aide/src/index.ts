// 助手: a conversation with the city's assistant. Where the page draws views
// (packages/ui), 助手 is V0.2's aide: the app hands it the city's events and
// keeps the reminders and the conversation on this device (assist.ts); the
// city's model is its AI service (svc.ai, optional); other apps' abilities
// are not given to apps yet. Elsewhere
// it is the page below, whose conversation lives only in the page's state:
// until the city provides AI it answers one kind of ask by itself: a line
// that mentions 活动, 今天, 明天 or 本周 gets the matching events from the
// shared calendar (ev/*, whose offices are judged there). It signs nothing.

import { type AppContext, definePage, type Grants, type Happening, PAGE_SERVICES, type Page, readCalendar, span, ui } from "@pol/app-kit";
import { assistOf } from "./assist.ts";

export const name = "aide";
// The city's AI answers; without it the page says the assistant is not enabled, and the rest still works.
export const inject = { required: [...PAGE_SERVICES, "data"], optional: ["svc.ai"] } as const;
export const grants: Grants = {
  data: { read: ["aide/reminders", "aide/thread"], write: ["aide/reminders", "aide/thread"] },
};

type Ctx = AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>;

const DAY = 24 * 60 * 60_000;

/** What an ask is about: a stretch of time and what to call it; undefined when the ask is not about events. */
export function ask(text: string, now: number, zone: number): { label: string; from: number; to: number } | undefined {
  const shift = zone * 60_000;
  const days = Math.floor((now + shift) / DAY);
  const today = days * DAY - shift;
  if (text.includes("今天")) return { label: "今天", from: today, to: today + DAY };
  if (text.includes("明天")) return { label: "明天", from: today + DAY, to: today + 2 * DAY };
  if (text.includes("本周")) {
    // 1970-01-01 was a Thursday; the week runs Monday to Sunday.
    const monday = today - ((days + 3) % 7) * DAY;
    return { label: "本周", from: monday, to: monday + 7 * DAY };
  }
  if (text.includes("活动")) return { label: "接下来", from: now, to: Number.POSITIVE_INFINITY };
  return undefined;
}

/** The events an ask gets: on, not ended, and within the stretch it names. Undefined when the ask is not about events. */
export function match(
  text: string,
  events: readonly Happening[],
  now: number,
  zone: number,
): { label: string; events: Happening[] } | undefined {
  const asked = ask(text, now, zone);
  if (!asked) return undefined;
  return {
    label: asked.label,
    events: events.filter((e) => e.standing === "on" && e.body.end > now && e.body.start < asked.to && e.body.end > asked.from),
  };
}

interface Line {
  readonly mine: boolean;
  readonly text: string;
  readonly events?: readonly Happening[];
}

interface State {
  lines: Line[];
  draft: string;
}

export function apply(ctx: Ctx): void {
  ctx.slots.show("aide", assistOf(ctx));

  const send = (page: Page<State>): void => {
    const text = page.state.draft.trim();
    page.set({ lines: [...page.state.lines, { mine: true, text }], draft: "" });
    page.run(async () => {
      const city = await ctx.city.refresh();
      const now = ctx.clock.now();
      const found = match(text, await readCalendar(ctx.store, city), now, ctx.clock.zone());
      const answer: Line = !found
        ? { mine: false, text: "现在只能查活动：问今天、明天、本周，或直接问活动。" }
        : found.events.length === 0
          ? { mine: false, text: `${found.label}没有活动。` }
          : { mine: false, text: `${found.label}有 ${found.events.length} 场活动。`, events: found.events };
      page.set({ lines: [...page.state.lines, answer] });
    });
  };

  const render = (page: Page<State>): ui.View => {
    const { lines, draft } = page.state;
    const zone = ctx.clock.zone();
    const me = ctx.city.now().me;
    return ui.page(
      { title: "助手", sub: ctx.city.now().label },
      ui.needs("AI"),
      lines.length === 0
        ? ui.empty("问一句，比如：今天有什么活动？")
        : ui.list(
            ...lines.flatMap((line) => [
              ui.row({ title: line.text, lead: line.mine ? (me === undefined ? ui.chip("我") : ui.who(me, "我")) : ui.icon("a-quote") }),
              ...(line.events ?? []).map((e) =>
                ui.row({
                  title: e.body.title,
                  sub: [span(e.body.start, e.body.end, zone), e.body.place !== "" && ` · ${e.body.place}`],
                }),
              ),
            ]),
          ),
      ui.form(
        ui.input(draft, (next) => page.set({ draft: next }), { placeholder: "问活动" }),
        ui.actions(ui.button("发送", () => send(page), { tone: "accent", disabled: page.busy || draft.trim() === "" })),
      ),
    );
  };

  definePage<State>(ctx, { state: { lines: [], draft: "" }, render });
}
