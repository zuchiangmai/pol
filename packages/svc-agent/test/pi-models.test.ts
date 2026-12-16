import type { Message } from "@earendil-works/pi-ai";
import { expect, test } from "vitest";
import { type AgentChatRequest, createPolPiModels, POL_PI_PROVIDER_ID } from "../src/pi-models.ts";

test("parallel tool results stay together before their images on the initial request and follow-up", async () => {
  const requests: AgentChatRequest[] = [];
  const calls = ["call", "read", "read"].map((name, index) => ({
    id: `call_${index}`,
    type: "function",
    function: { name, arguments: "{}" },
  }));
  const models = createPolPiModels({
    async invoke(req) {
      requests.push(req);
      return { text: "", calls, model: "pol-main", tokens: 10, cut: false };
    },
  });
  const model = models.getModel(POL_PI_PROVIDER_ID, "assistant");
  if (!model) throw new Error("Missing assistant model");
  const messages: Message[] = [{ role: "user", content: "Prepare an article.", timestamp: 1 }];
  messages.push(await models.complete(model, { messages }));
  for (const call of calls) {
    messages.push({
      role: "toolResult",
      toolName: call.function.name,
      toolCallId: call.id,
      isError: false,
      timestamp: 2,
      content:
        call.function.name === "call"
          ? [{ type: "text", text: "Materials" }]
          : [{ type: "image", mimeType: "image/jpeg", data: call.id === "call_1" ? "YQ==" : "Yg==" }],
    });
  }
  await models.complete(model, { messages });
  messages.push({ role: "user", content: "Include both languages.", timestamp: 3 });
  await models.complete(model, { messages });

  const expected = [
    { role: "tool", tool_call_id: "call_0", content: "Materials" },
    { role: "tool", tool_call_id: "call_1" },
    { role: "tool", tool_call_id: "call_2" },
    { role: "user", images: ["data:image/jpeg;base64,YQ==", "data:image/jpeg;base64,Yg=="] },
  ];
  expect(requests[1]?.messages.slice(2)).toMatchObject(expected);
  expect(requests[2]?.messages.slice(2)).toMatchObject([...expected, { role: "user", content: "Include both languages." }]);
});
