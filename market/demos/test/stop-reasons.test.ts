import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyLanguages, appWords } from "@pol/locale/words";
import { expect, test } from "vitest";
import { type AstNode, parseModule, staticStringValue, walkAst } from "../../../scripts/ast.ts";

const ROOTS = [
  join(import.meta.dirname, "../../../packages/srv-demos/src"),
  join(import.meta.dirname, "../../../packages/svc-city-mcp/src"),
];
const SENTENCE = /^\p{Lu}[^\n]*\s[^\n]*[.?!]$/u;
const RESTORED_CHECKPOINT = "restored";
const WORDED_BY_THE_CARD = "stopped by user";

const nameOf = (node: unknown): unknown => (node as AstNode).name;
const isSentence = (text: string): boolean => SENTENCE.test(text);

function reasonsIn(root: string, file: string): string[] {
  const path = join(root, file);
  const ast = parseModule(readFileSync(path, "utf8"), path);
  const constants = new Map<unknown, string>();
  walkAst(ast, (node) => {
    const text = node.type === "VariableDeclarator" ? staticStringValue(node.init) : undefined;
    if (text !== undefined) constants.set(nameOf(node.id), text);
  });
  const found: string[] = [];
  const collect = (target: AstNode, wanted: (text: string) => boolean): void =>
    walkAst(target, (node) => {
      const text = staticStringValue(node) ?? constants.get(nameOf(node));
      if (text !== undefined && wanted(text)) found.push(text);
    });
  walkAst(ast, (node) => {
    if (node.type === "Property" && nameOf(node.key) === "stopReason") collect(node.value as AstNode, isSentence);
  });
  return found;
}

test("every reason the assistant stops with has Simplified Chinese for the status card", async () => {
  await applyLanguages(["zh-Hans"]);
  const t = appWords("demos");
  const raw = [
    RESTORED_CHECKPOINT,
    ...ROOTS.flatMap((root) =>
      readdirSync(root, { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".ts"))
        .flatMap((file) => reasonsIn(root, file)),
    ),
  ];
  const reasons = new Set(raw);
  reasons.delete(WORDED_BY_THE_CARD);
  expect([...reasons].filter((reason) => t(reason) === reason).map((reason) => `${t.id(reason)} ${reason}`)).toEqual([]);
});
