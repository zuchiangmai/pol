import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyLanguages, appWords } from "@pol/locale/words";
import { expect, test } from "vitest";
import { safeJobReason } from "../../../packages/svc-agent/src/draft-evidence.ts";
import { describeStop, INTERRUPTION_MESSAGES } from "../../../packages/svc-agent/src/interruption.ts";
import { type AstNode, parseModule, staticStringValue, walkAst } from "../../../scripts/ast.ts";

const agent = join(import.meta.dirname, "../../../packages/svc-agent/src");
const SENTENCE = /^\p{Lu}[^\n]*\s[^\n]*[.?!]$/u;
const RESTORED_CHECKPOINT = "restored";
const WORDED_BY_THE_CARD = "stopped by user";

const nameOf = (node: unknown): unknown => (node as AstNode).name;
const isSentence = (text: string): boolean => SENTENCE.test(text);
const isKnownReason = (text: string): boolean =>
  safeJobReason({ state: "failed", error: text } as Parameters<typeof safeJobReason>[0]) !== undefined;

function reasonsIn(file: string): string[] {
  const path = join(agent, file);
  const ast = parseModule(readFileSync(path, "utf8"), path);
  const constants = new Map<unknown, string>();
  walkAst(ast, (node) => {
    const text = node.type === "VariableDeclarator" ? staticStringValue(node.init) : undefined;
    if (text !== undefined) constants.set(nameOf(node.id), text);
  });
  const found: string[] = [];
  const collect = (root: AstNode, wanted: (text: string) => boolean): void =>
    walkAst(root, (node) => {
      const text = staticStringValue(node) ?? constants.get(nameOf(node));
      if (text !== undefined && wanted(text)) found.push(text);
    });
  collect(ast, isKnownReason);
  walkAst(ast, (node) => {
    if (node.type === "NewExpression" && nameOf(node.callee) === "AgentInterruption") {
      for (const argument of node.arguments as AstNode[]) collect(argument, isSentence);
    }
    if (node.type === "Property" && nameOf(node.key) === "reason") collect(node.value as AstNode, isSentence);
  });
  return found;
}

test("every reason the assistant stops with has Simplified Chinese for the status card", async () => {
  await applyLanguages(["zh-Hans"]);
  const t = appWords("demos");
  const files = readdirSync(agent, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
  const raw = [...INTERRUPTION_MESSAGES, ...files.flatMap(reasonsIn), RESTORED_CHECKPOINT];
  const reasons = new Set(raw.flatMap((reason) => [reason, describeStop(reason)]));
  reasons.delete(WORDED_BY_THE_CARD);
  expect(reasons.size).toBeGreaterThan(50);
  expect([...reasons].filter((reason) => t(reason) === reason).map((reason) => `${t.id(reason)} ${reason}`)).toEqual([]);
});
