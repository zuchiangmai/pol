import { expect, test } from "vitest";
import { cliNextStep, formatHumanData, formatTable } from "../src/format.ts";
import { shapeOutputData } from "../src/shaping.ts";

test("command hints use enabled CLI names without rewriting data, URLs, grants or tool names", () => {
  const commands = { list: {}, get: {}, saveDraft: {} };
  const show = (message: string) => cliNextStep(message, "notes", commands);
  expect(show("Run notes.list --limit 2 and retry notes.saveDraft.")).toBe("Run pol notes list --limit 2 and retry pol notes saveDraft.");
  expect(show("Look up keys via notes.list or notes.get.")).toBe("Look up keys via pol notes list or pol notes get.");
  expect(show('Try "notes.get".')).toBe('Try "pol notes get".');
  expect(cliNextStep("Run demo-poll.list.", "demo-poll", commands)).toBe("Run pol demo-poll list.");
  for (const text of [
    "Run pol notes list.",
    "Run notes.deleted.",
    "Run other.list.",
    "Run notes.constructor.",
    "Use notes.list.json or ./notes.list.",
    "Check https://notes.list or user@notes.list.",
    "Use --can notes.list and inspect MCP tool notes.list.",
    "Run notes.list/files and try notes.listing.",
    "Grant notes.list to an assistant.",
  ]) {
    expect(show(text)).toBe(text);
  }
});

test("qualified and short list fields preserve the same rows and paging metadata", () => {
  const notes = [{ text: "Hi", key: "k", omit: true, creator: { id: 1, name: "A" } }];
  const data = { notes, total: 2, nextCursor: "next" };
  const short = shapeOutputData(data, { fields: ["text", "key", "creator.name"] }).data;
  expect(short).toEqual({ notes: [{ text: "Hi", key: "k", creator: { name: "A" } }], total: 2, nextCursor: "next" });
  expect(shapeOutputData(data, { fields: ["notes.text", "notes.key", "notes.creator.name"] }).data).toEqual(short);
  expect(shapeOutputData(data, { fields: ["notes.text", "key", "creator.name"] }).data).toEqual(short);
  expect(shapeOutputData({ ...data, notes: [] }, { fields: ["notes.text"] }).data).toEqual({ ...data, notes: [] });
  expect(shapeOutputData(data, { fields: ["notes.text", "total"] }).data).toEqual({ notes: [{ text: "Hi" }], total: 2 });
  const nested = { page: { rows: notes } };
  expect(shapeOutputData(nested, { fields: ["page.rows.text", "page.rows.key"] }).data).toEqual({
    page: { rows: [{ text: "Hi", key: "k" }] },
  });
});

test("empty maps and empty lists can show the plugin's return description within terminal width", () => {
  const options = { columns: 24, truncate: true, returnDoc: "\u001b[31mOpen the menu to add a new entry.\u001b[0m" };
  for (const data of [{}, { options: [] }]) {
    const rendered = formatHumanData(data, options);
    expect(rendered).toContain("Open the menu");
    expect(rendered).not.toContain("\u001b");
    expect(rendered.split("\n").every((line) => line.length <= 24)).toBe(true);
  }
  expect(formatHumanData({ total: 0 }, options)).not.toContain("Open");
  expect(formatHumanData({ options: [] })).toBe("(none)");
});

test("terminal output respects narrow widths and pipes keep complete values", () => {
  const row = {
    id: "a".repeat(70),
    title: "Workshop",
    place: "Long place ".repeat(8),
    start: 1800000000000,
    description: "b".repeat(200),
    tags: ["one", "two"],
    organizer: "c".repeat(40),
    price: 100,
    count: 2,
  };
  for (const columns of [36, 80, 120]) {
    const options = { truncate: true, columns };
    const table = formatHumanData({ events: [row], nextCursor: "p".repeat(110) }, options);
    expect(table).toContain("Workshop");
    expect(table).not.toContain(String(row.start));
    for (const line of table.split("\n")) expect(line.length).toBeLessThanOrEqual(columns);
  }
  const raw = formatTable([row], { truncate: false });
  expect(raw).toContain(String(row.start));
  expect(raw).toContain(row.description);
});

test("shorthand list fields preserve the service response around the rows", () => {
  const data = { items: [{ id: 1, title: "One" }], echo: "query", facets: { books: 1 } };
  expect(shapeOutputData(data, { fields: ["title"] }).data).toEqual({ ...data, items: [{ title: "One" }] });
});

test("qualified list selectors include only row fields and paging information", () => {
  const data = { rows: [{ id: "t1", title: "A" }], total: 1, unrelated: "hidden", extra: { other: true } };
  expect(shapeOutputData(data, { fields: ["rows.title"] }).data).toEqual({ rows: [{ title: "A" }], total: 1 });
});

test("terminal output abbreviates embedded images and keeps the adjacent fields", () => {
  const logo = `data:image/png;base64,${"A".repeat(31000)}`;
  const data = { city: { logo, name: "Example", host: { count: 2 } } };
  const tty = formatHumanData(data, { truncate: true, columns: 80 });
  expect(tty).toContain("(image)");
  expect(tty).toContain("Example");
  expect(tty.length).toBeLessThan(120);
  expect(formatHumanData(data, { truncate: false })).toContain(logo);
});

test("short terminal tables prioritize a readable title and use screen cells for wide text", () => {
  const title = "Weekly planning session";
  const row = { id: "x".repeat(80), title, start: 1800000000000, place: "会場".repeat(30), owner: "y".repeat(60), extra: "z".repeat(60) };
  const table = formatTable([row], { truncate: true, columns: 80 });
  expect(table).toContain(title);
  for (const line of table.split("\n")) expect(line.replaceAll(/[会場]/g, "xx").length).toBeLessThanOrEqual(80);
});
