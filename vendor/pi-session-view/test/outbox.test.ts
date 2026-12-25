// From agents `examples/next/harnesses/pi/src/tests/outbox.test.ts`; README.md lists the changes.
import { describe, expect, it } from "vitest";
import { PiCommandOutbox } from "../src/index.ts";

describe("the client command outbox", () => {
  it("names each submit with an operation id and keeps it until a result", () => {
    const outbox = new PiCommandOutbox();
    const submit = outbox.submit("hello", "followUp");

    expect(submit).toMatchObject({
      type: "submit",
      input: "hello",
      whenBusy: "followUp"
    });
    expect(submit.operationId).toBe(submit.id);
    expect(outbox.pending()).toEqual([submit]);

    outbox.receive({ type: "result", id: "other", result: null });
    expect(outbox.pending()).toEqual([submit]);
    outbox.receive({ type: "result", id: submit.id, result: null });
    expect(outbox.pending()).toEqual([]);
  });

  it("drops a submit the server answered with an error", () => {
    const outbox = new PiCommandOutbox();
    const submit = outbox.submit("hello");
    outbox.receive({ type: "error", id: submit.id, message: "rejected" });
    expect(outbox.pending()).toEqual([]);
  });

  it("sends nothing on open with nothing pending", () => {
    const outbox = new PiCommandOutbox();
    const sent: string[] = [];
    outbox.sendPending((data) => sent.push(data));
    expect(sent).toEqual([]);

    const submit = outbox.submit("hello");
    outbox.receive({ type: "result", id: submit.id, result: null });
    outbox.sendPending((data) => sent.push(data));
    expect(sent).toEqual([]);
  });

  it("sends an unanswered submit again under the same operation id", () => {
    const outbox = new PiCommandOutbox();
    const submit = outbox.submit("hello");
    const sent: string[] = [];
    outbox.sendPending((data) => sent.push(data));
    outbox.sendPending((data) => sent.push(data));
    expect(sent.map((data) => (JSON.parse(data) as { operationId: string }).operationId)).toEqual([submit.operationId, submit.operationId]);
  });
});
