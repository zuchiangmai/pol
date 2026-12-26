import { describe, expect, it } from "vitest";
import { type CallResult, callFailed, callStatus, listedCalls, resultStatus, shownOutput } from "../src/index.ts";

function result(text: string, options: { isError?: boolean; diagnostics?: readonly object[]; details?: unknown } = {}): CallResult {
	return {
		model: [{ role: "toolResult", content: [{ type: "text", text }], isError: options.isError ?? false, details: options.details }],
		data: options.diagnostics === undefined ? {} : { diagnostics: options.diagnostics },
	};
}

const note = (code: string, severity = "error") => ({ code, severity, message: `${code}!` });

describe("a call's status", () => {
	it("is its result's when it has one", () => {
		expect(resultStatus(result("ok"))).toBe("done");
		expect(resultStatus(result("no", { isError: true }))).toBe("error");
		expect(resultStatus(result("cut", { isError: true, diagnostics: [note("interrupted")] }))).toBe("interrupted");
		expect(resultStatus(result("cut", { isError: true, diagnostics: [note("aborted")] }))).toBe("cancelled");
		expect(resultStatus(result("cut", { isError: true, diagnostics: [note("abandoned")] }))).toBe("cancelled");
		expect(callStatus(result("ok"), { status: "running" }, true)).toBe("done");
	});

	it("is its live slot's while it runs, and interrupted once its run ended without either", () => {
		expect(callStatus(undefined, { status: "running" }, true)).toBe("running");
		expect(callStatus(undefined, { status: "sleeping" }, true)).toBe("parked");
		expect(callStatus(undefined, { status: "waiting" }, true)).toBe("parked");
		expect(callStatus(undefined, undefined, true)).toBe("pending");
		expect(callStatus(undefined, undefined, false)).toBe("interrupted");
	});

	it("counts an error and a restart's cut as failed, a stop not", () => {
		expect((["error", "interrupted"] as const).every(callFailed)).toBe(true);
		expect((["done", "cancelled", "running", "parked", "pending"] as const).some(callFailed)).toBe(false);
	});
});

describe("what a call gave back", () => {
	it("is its own output, else why it failed", () => {
		expect(shownOutput(result("42"))).toBe("42");
		const cut: CallResult = {
			model: [{ content: [{ type: "text", text: "<diagnostics>" }], isError: true }],
			data: { diagnostics: [note("notice", "info"), note("interrupted")] },
		};
		expect(shownOutput(cut)).toBe("interrupted!");
	});

	it("reads stored data of another shape as none", () => {
		expect(resultStatus({ data: { diagnostics: "x" } })).toBe("done");
		expect(listedCalls("codemode", result("", { details: { calls: 1 } }))).toBeUndefined();
		expect(listedCalls("read", result("", { details: { calls: [] } }))).toBeUndefined();
		expect(listedCalls("codemode", result("", { details: { calls: [] } }))).toEqual([]);
	});
});
