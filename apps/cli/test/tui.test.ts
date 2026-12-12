import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { expect, onTestFinished, test, vi } from "vitest";
import type { Client, Reply } from "../src/tui/client.ts";
import { draw } from "../src/tui/render.ts";
import { width } from "../src/tui/screen.ts";
import { Session } from "../src/tui/session.ts";

const entry = join(import.meta.dirname, "../src/main.ts");

test("tui is opt-in and leaves scripts and redirected streams usable", () => {
  for (const argv of [["tui", "--help"], ["--help", "tui"], ["--help"]]) {
    const result = spawnSync(process.execPath, [entry, ...argv], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("pol tui");
  }
  const piped = spawnSync(process.execPath, [entry, "tui", "--local"], { encoding: "utf8", timeout: 5000 });
  expect(piped.status).toBe(2);
  expect(piped.stderr).toMatch(/terminal/i);
  expect(piped.stdout).toBe("");
});

test("offline TUI reads and writes with the same local CLI identity", async () => {
  const { client } = await import("../src/tui/client.ts");
  const dir = mkdtempSync(join(tmpdir(), "pol-tui-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const cli = client({ dir, local: true });
  expect(await cli.call(["identity", "whoami"])).toMatchObject({ data: {} });
  await cli.call(["identity", "create", "--name", "local-test"]);
  const session = new Session(cli, () => {});
  await session.start();
  expect(session.who).not.toBe("");
  session.menu = session.menuLabels.indexOf("Notes");
  await session.key("return");
  await session.key("n");
  await session.key("", "Tea 茶");
  await session.key("return");
  expect(session.items[0]?.title).toBe("Tea 茶");
  const notes = await cli.call(["notes", "list"]);
  expect(notes.data.notes).toMatchObject([{ text: "Tea 茶" }]);
  expect((await cli.call(["identity", "whoami"])).data.active).toBeDefined();
  await session.key("escape");
  await session.key("end");
  await session.key("return");
  expect(session.prompt?.kind).toBe("logout");
  await session.key("escape");
  expect(session.who).not.toBe("");
}, 30000);

function demo(call: Client["call"]): Session {
  return new Session({ call, label: "city.example", host: "https://city.example", local: false }, () => {});
}

test("the local account menu works before Today finishes and ignores a late reply", async () => {
  let finish: (() => void) | undefined;
  const s = demo(async ([app]) => {
    if (app === "identity") return { data: { accounts: [] }, status: "" };
    return new Promise<Reply>((resolve) => {
      finish = () => resolve({ data: { events: [{ title: "Late event" }] }, status: "" });
    });
  });
  const starting = s.start();
  await vi.waitFor(() => expect(finish).toBeDefined());
  await s.key("end");
  await s.key("up");
  await s.key("return");
  finish?.();
  await starting;
  expect(s.section).toBe("Accounts");
  expect(s.items.at(-1)?.title).toBe("Add Account");
  expect(draw(s, 90, 22).join("")).not.toContain("Late event");
});

test("searches across pages, carries the query forward, and returns to the same event", async () => {
  const seen: string[][] = [];
  const s = demo(async (args) => {
    seen.push(args);
    return {
      data: {
        items: [
          { id: "1", title: "Tea 茶" },
          { id: "2", title: "Tea tasting" },
        ],
        nextCursor: "next",
      },
      status: "",
    };
  });
  await s.key("j");
  await s.key("return");
  await s.key("/");
  await s.key("", "Tea");
  await s.key("return");
  expect(seen.at(-1)).toContain("--query=Tea");
  await s.key("]");
  expect(seen.at(-1)).toEqual(expect.arrayContaining(["--query=Tea", "--cursor", "next"]));
  await s.key("down");
  await s.key("return");
  expect(s.current.page.title).toBe("Tea tasting");
  await s.key("escape");
  expect(s.current.selection).toBe(1);
  await s.key("escape");
  expect(seen.at(-1)).not.toContain("--query=Tea");
});

test("commands are discoverable offline without executing the selected command", async () => {
  const s = demo(async () => {
    throw new Error("Unexpected command");
  });
  s.menu = s.menuLabels.indexOf("Commands");
  await s.key("return");
  expect(s.items.length).toBeGreaterThan(30);
  for (const term of ["notes", "write"]) {
    await s.key("/");
    await s.key("", term);
    await s.key("return");
    await s.key("return");
  }
  expect(s.current.page).toMatchObject({ kind: "detail", title: "pol notes write" });
  expect(s.message).toBe("");
});

test("renders untrusted city text within the available cells across terminal sizes", async () => {
  const s = demo(async () => ({
    data: { events: [{ title: "茶👩🏾‍💻\x1b[2J".repeat(14), start: 123 }], city: { name: "town\x1b[2J" } },
    status: "partial",
  }));
  await s.start();
  for (const key of ["", "return", "?", "escape", "v", "return"]) {
    if (key) await s.key(key);
    for (const [cols, rows] of [
      [20, 4],
      [36, 10],
      [48, 14],
      [70, 18],
      [80, 24],
      [140, 50],
    ] as const) {
      const frame = draw(s, cols, rows);
      expect(frame.length).toBeLessThanOrEqual(rows);
      expect(Math.max(...frame.map(width))).toBeLessThanOrEqual(cols);
      expect(frame.join("")).not.toContain("\x1b[2J");
    }
  }
});

test("leaving sign-in aborts the relay and discards late completions", async () => {
  const s = demo(
    (_args, signal, progress) =>
      new Promise((resolve) => {
        progress?.({ type: "login_code", url: "https://city.example/#temporary" });
        signal?.addEventListener("abort", () => resolve({ data: { active: { name: "late" } }, status: "" }), { once: true });
      }),
  );
  await s.key("end");
  const pending = s.key("return");
  expect(draw(s, 80, 24).join("")).toContain("temporary");
  await s.key("escape");
  await pending;
  expect(s.who).toBe("");
  expect(draw(s, 80, 24).join("")).not.toContain("temporary");
});

test("terminal geometry preserves graphemes and cannot display embedded terminal commands", async () => {
  const { fit, width, clean } = await import("../src/tui/screen.ts");
  expect(width("茶👩🏾‍💻é")).toBe(5);
  expect(stripVTControlCharacters(fit("Tea 茶室", 7))).toBe("Tea 茶…");
  expect(clean("Foo\x1b[2J\r\n\tBar\x07")).toBe("Foo Bar");
});
