import { applyLanguages, domain } from "@pol/locale/words";
import { expect, test } from "vitest";
import { types } from "../src/types.ts";

const vault = (word: string): string => {
  const own = domain("pol-vault")(word);
  if (own !== word) return own;
  const perm = domain("pol-perm")(word);
  return perm !== word ? perm : domain("os")(word);
};

test("Vault names Post's records by the app's name, not the workshop's Publish or the shell's Releases", async () => {
  await applyLanguages(["zh-Hans"]);
  expect(types.map((t) => vault(t.word))).toEqual(types.map(() => "发布"));
  await applyLanguages(["en"]);
  expect(types.map((t) => vault(t.word))).toEqual(types.map(() => "Post"));
  await applyLanguages(["ja"]);
  expect(types.map((t) => vault(t.word))).toEqual(types.map(() => "投稿"));
});
