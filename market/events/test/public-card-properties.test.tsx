import { withFrom } from "@pol/contract/routes";
import { appWords } from "@pol/locale/words";
import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { PageProps } from "../src/client/event.tsx";
import { evSlug, type Kit } from "../src/client/kit.ts";
import { moment } from "../src/client/lib/ev.ts";
import { ActionCard, Join } from "../src/client/public.tsx";
import type { PublicEventView } from "../src/model.ts";
import { publicEventOf } from "../src/select.ts";
import * as data from "./screens/data.ts";

const HOUR = 3_600_000;
const NOW = data.AT;
const HERE = `/events/${data.READING}` as const;
const t = appWords("events");
const acts = { join: () => undefined, leave: () => undefined, calendar: () => undefined, scan: () => undefined };
const strip = () => <i data-strip="here" />;

const whenArb = fc.constantFrom(NOW + 48 * HOUR, NOW - HOUR / 2, NOW - 72 * HOUR);
const eventArb = fc.record({
  start: whenArb,
  state: fc.constantFrom("", "", "cancelled", "ended", "live"),
  scope: fc.constantFrom("public", "polis"),
  approve: fc.boolean(),
  checkin: fc.constantFrom("off", "self", "host"),
  plan: fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
} as const);

function viewOf(spec: typeof eventArb extends fc.Arbitrary<infer S> ? S : never, me: string, status: string): PublicEventView {
  const mine =
    status === "" || me === "" ? [] : [data.person(me, status, NOW - 96 * HOUR, status === "checked" ? { checkAt: spec.start } : {})];
  const e = data.ev(data.READING, data.ME, "读书会", spec.start, { ...spec, people: new Map(mine.map((p) => [p.who, p])) });
  const view = publicEventOf({ world: new Map([[e.id, e]]), me, city: null }, { city: data.CITY, event: data.READING }, NOW);
  if (!view) throw new Error("no such event");
  return view;
}

const draw = (view: PublicEventView, signedIn: boolean, closed: boolean): string =>
  renderToStaticMarkup(<ActionCard t={t} view={view} signedIn={signedIn} closed={closed} acts={acts} strip={strip} here={HERE} />);

describe("the public page's sign-up card", () => {
  test("for nobody signed in, an open event offers the way to sign in as its one action and no button that writes (fix b54ea5208)", () => {
    fc.assert(
      fc.property(eventArb, (spec) => {
        const view = viewOf(spec, "", "");
        fc.pre(view.phase === "before" || view.phase === "day");
        const html = draw(view, false, false);
        expect(html).not.toContain("<button");
        expect(html.split("<a ").length - 1).toBe(1);
        expect(html).toContain(`href="${withFrom("/receive", HERE).replaceAll("&", "&amp;")}"`);
      }),
      { numRuns: 100 },
    );
  });

  test("whoever looks and whenever, no card is drawn around an empty body, and after the event the strip is drawn for everyone (fix 38907f5f6)", () => {
    fc.assert(
      fc.property(
        eventArb,
        fc.constantFrom("", data.ANN),
        fc.constantFrom("", "going", "pending", "rejected", "checked"),
        fc.boolean(),
        (spec, me, status, closed) => {
          const view = viewOf(spec, me, status);
          const html = draw(view, me !== "", closed);
          expect(html).not.toContain('<div class="in"></div>');
          if (view.phase === "after") expect(html).toContain('data-strip="here"');
        },
      ),
      { numRuns: 200 },
    );
  });

  test("in the wide drawer nobody signed in is offered the way to sign in, with the way back to this event, and never a sign-up that writes (fix 1ab7dffa8)", () => {
    fc.assert(
      fc.property(eventArb, (spec) => {
        const e = data.ev(data.READING, data.ME, "读书会", spec.start, spec);
        const m = moment(e, NOW);
        fc.pre(m === "before" || m === "day");
        const held: Pick<Kit, "t" | "me" | "closed" | "world"> = { t, me: "", closed: undefined, world: new Map([[e.id, e]]) };
        const k = held as Kit;
        const props: PageProps = { k, e, m, now: NOW, role: "", run: (fn) => () => void fn(), owner: { sub: e.id }, view: undefined };
        const html = renderToStaticMarkup(<Join {...props} />);
        expect(html).not.toContain("<button");
        expect(html.split("<a ").length - 1).toBe(1);
        expect(html).toContain(`href="${withFrom("/receive", `/events/${evSlug(k, e)}`).replaceAll("&", "&amp;")}"`);
      }),
      { numRuns: 100 },
    );
  });
});
