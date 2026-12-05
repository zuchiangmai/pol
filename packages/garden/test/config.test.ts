import { expect, test } from "vitest";
import { Config } from "../src/host.ts";

const read = (over: Record<string, unknown>) =>
  Config["~standard"].validate(over) as { value?: { seatEditors: string }; issues?: unknown[] };

test("seatEditors is coordinators unless set, and nothing but coordinators or issuer", () => {
  expect(read({}).value?.seatEditors).toBe("coordinators");
  expect(read({ seatEditors: "issuer" }).value?.seatEditors).toBe("issuer");
  expect(read({ seatEditors: "anyone" }).issues).toHaveLength(1);
});
