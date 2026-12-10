import { expect, test } from "vitest";
import { hintAt } from "../src/client/chat/chat-hint.ts";

const LINES = ["我的体重", "血糖？"];

test("each example is typed a character at a time, held for 3 s, cleared, and followed by the next, round and round", () => {
  expect(hintAt(LINES, 0)).toBe("我");
  expect(hintAt(LINES, 110)).toBe("我的");
  expect(hintAt(LINES, 330)).toBe("我的体重");
  expect(hintAt(LINES, 440 + 2_999)).toBe("我的体重");
  expect(hintAt(LINES, 440 + 3_000)).toBe("");
  const second = 440 + 3_500;
  expect(hintAt(LINES, second)).toBe("血");
  expect(hintAt(LINES, second + 220)).toBe("血糖？");
  const round = second + 330 + 3_500;
  expect(hintAt(LINES, round)).toBe("我");
  expect(hintAt([], 1_000)).toBe("");
});
