// @vitest-environment happy-dom
//
// 日志's list under 我写的 (notes.ts listNotes): a person who has written
// nothing sees one line that says so, not an empty heading; once there is a
// note, the line goes and the notes are listed.

import { expect, test } from "vitest";
import { listNotes } from "../src/notes.ts";

test("with no notes the line that says so is shown in place of the list; with notes, the notes", () => {
  const list = document.createElement("ul");
  const none = document.createElement("p");
  none.textContent = "暂无记录";
  none.hidden = true;

  listNotes(list, none, []);
  expect([list.hidden, none.hidden]).toEqual([true, false]);

  const row = document.createElement("li");
  row.textContent = "第一条";
  listNotes(list, none, [row]);
  expect([list.hidden, none.hidden]).toEqual([false, true]);
  expect(list.textContent).toBe("第一条");

  listNotes(list, none, []);
  expect([list.hidden, none.hidden, list.childElementCount]).toEqual([true, false, 0]);
});
