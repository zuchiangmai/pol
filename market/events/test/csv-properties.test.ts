import { appWords } from "@pol/locale/words";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { exportGuests } from "../src/client/manage/csv.ts";
import type { EventsSnap } from "../src/model.ts";
import * as data from "./screens/data.ts";

const COLUMNS = 7;
const RISKY = /^[=+\-@\t\r]/;

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i] ?? "";
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 2;
      } else if (c === '"') {
        quoted = false;
        i += 1;
      } else {
        field += c;
        i += 1;
      }
    } else if (c === '"' && field === "") {
      quoted = true;
      i += 1;
    } else if (c === ",") {
      row.push(field);
      field = "";
      i += 1;
    } else if (c === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += 2;
    } else {
      field += c;
      i += 1;
    }
  }
  if (field !== "" || row.length > 0) rows.push([...row, field]);
  return rows;
}

const tricky = fc.constantFrom("=", "+", "-", "@", "\t", "\r", "\n", '"', ",", "'", "1", "e", " ", "a", "王");
const textArb = fc.array(tricky, { minLength: 1, maxLength: 20 }).map((parts) => parts.join(""));
const guestArb = fc.record({ who: textArb, name: textArb });

describe("the exported guest list", () => {
  test("every row parses back to seven columns holding the guest's name and ID, none of them starting a formula (fix 76aa5e926)", () => {
    const t = appWords("events");
    fc.assert(
      fc.property(fc.uniqueArray(guestArb, { minLength: 1, maxLength: 6, selector: (guest) => guest.who }), (guests) => {
        const people = guests.map(({ who }, i) => data.person(who, "going", data.AT + i));
        const names = new Map(guests.map(({ who, name }) => [who, name]));
        const e = data.ev(data.READING, data.ME, "读书会", data.AT, { people: new Map(people.map((p) => [p.who, p])) });
        const snap: EventsSnap = {
          loaded: true,
          me: data.ME,
          world: new Map([[e.id, e]]),
          gone: new Set(),
          city: null,
          pref: {},
          reviewSeen: { since: 0, ids: {} },
          joinSeen: { since: 0, ids: {} },
        };
        const out = exportGuests(t, snap, { city: data.CITY, event: data.READING }, (who) => names.get(who) ?? "");
        if (!out.ok) throw new Error(out.error.code);
        const [bom, ...body] = out.data.text;
        expect(bom).toBe("﻿");
        const [head, ...rows] = parseCsv(body.join(""));
        expect(head).toHaveLength(COLUMNS);
        expect(rows.map((row) => row.length)).toEqual(guests.map(() => COLUMNS));
        rows.forEach((row, i) => {
          const guest = guests[i];
          if (!guest) throw new Error("a row with no guest");
          const id = guest.who.slice(0, 16);
          expect([guest.name, `'${guest.name}`]).toContain(row[0]);
          expect([id, `'${id}`]).toContain(row[1]);
          expect(row.filter((value) => RISKY.test(value))).toEqual([]);
          if (/^\d+(e\d+)?$/i.test(id)) expect(row[1]).toBe(`'${id}`);
        });
      }),
      { numRuns: 200 },
    );
  });
});
