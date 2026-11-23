// The city's ai service as an app and the host's provider both see it (packages/host/src/plugins/ai.ts
// provides it; packages/host/SERVICES.md says what it is for): its calls, their inputs and outputs.

import { type FieldShape, service } from "@pol/zu";
import { KEY_CALL, STATE_CALL } from "./keyed.ts";

const MESSAGE = {
  type: "map",
  req: ["role"],
  fields: {
    role: { type: "string", doc: "system, user, assistant or tool." },
    content: { type: "string" },
    tool_calls: { type: "any", doc: "An assistant message's tool calls, as the last answer gave them in `calls`." },
    tool_call_id: { type: "string", doc: "A tool message: the call it answers." },
  },
} as const satisfies FieldShape;

export const description = service({
  $type: "svc",
  v: 1,
  name: "ai",
  doc: "A language model: takes a conversation and gives the model's next message.",
  calls: {
    chat: {
      doc: "Gives the model's answer to a conversation.",
      args: {
        type: "map",
        req: ["messages"],
        fields: {
          messages: { type: "list", items: MESSAGE },
          json: { type: "boolean", doc: "The answer is one JSON object; say so in the messages too." },
          max: { type: "integer", doc: "The most tokens the answer may have." },
          think: { type: "boolean", doc: "Let the model reason before it answers; slower. Default false." },
          tools: { type: "list", items: { type: "any" }, doc: "Functions the model may call, in the OpenAI tools form." },
        },
      },
      ret: {
        type: "map",
        req: ["text", "model", "tokens", "cut"],
        fields: {
          text: { type: "string" },
          calls: { type: "list", items: { type: "any" }, doc: "The tools the model calls, in the OpenAI tool_calls form." },
          model: { type: "string" },
          tokens: { type: "integer", doc: "Tokens used, question and answer." },
          cut: { type: "boolean", doc: "The answer stopped at the most tokens it may have." },
        },
      },
    },
    state: STATE_CALL,
    key: KEY_CALL,
  },
});
