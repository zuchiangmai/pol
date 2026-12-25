// How a tool call ended, read from Durable's live slot while it runs, then from its result: `interrupted` (a restart cut
// it) counts as an error, `cancelled` (a stop) does not.
//
// Adapted from pi `apps/roam/plugins/transcript/cards.ts` and `call-step.ts`; README.md lists the changes.

/** A call's status as a step shows it. */
export type CallStatus =
	| "pending"
	| "running"
	| "parked"
	| "done"
	| "error"
	| "interrupted"
	| "cancelled";

/** A remark Durable keeps about a call. */
export type CallDiagnostic = {
	readonly code: string;
	readonly severity: string;
	readonly message: string;
};

/** A result entry, as far as this file reads it. */
export type CallResult = {
	readonly model?: readonly unknown[] | undefined;
	readonly data?: unknown;
};

/** Durable's live slot of a call, as far as this file reads it. */
export type CallSlot = { readonly status: "pending" | "running" | "sleeping" | "waiting" | "done" };

/** A script's nested call as code mode's result details list it. */
export type ListedCall = {
	readonly id: number;
	readonly name: string;
	readonly args: string;
	readonly status: "running" | "ok" | "error" | "cancelled";
	readonly durationMs?: number;
	readonly error?: string;
};

type ResultMessage = {
	readonly content?: string | readonly { readonly type: string; readonly text?: string }[];
	readonly isError?: boolean;
	readonly details?: unknown;
};

/** Code mode's tool. */
export const CODEMODE_TOOL = "codemode";

/** A call's status: its result's, else its slot's, else pending while its run goes on and interrupted after. */
export function callStatus(result: CallResult | undefined, slot: CallSlot | undefined, busy: boolean): CallStatus {
	if (result !== undefined) return resultStatus(result);
	switch (slot?.status) {
		case "pending":
			return "pending";
		case "running":
			return "running";
		case "sleeping":
		case "waiting":
			return "parked";
		case "done":
			return "done";
		case undefined:
			return busy ? "pending" : "interrupted";
	}
}

/** How a result ended: by its last diagnostic's code, else its error flag. */
export function resultStatus(result: CallResult): CallStatus {
	switch (diagnosticsOf(result).at(-1)?.code) {
		case "interrupted":
			return "interrupted";
		case "aborted":
		case "abandoned":
			return "cancelled";
	}
	return messageOf(result)?.isError === true ? "error" : "done";
}

/** Whether a call failed: an error, or cut by a restart. */
export function callFailed(status: CallStatus): boolean {
	return status === "error" || status === "interrupted";
}

/**
 * What a call gave back: its own output; for a failed call without any, why it failed (its error diagnostics' words).
 * Durable's other notes (info and warnings) are not output.
 */
export function shownOutput(result: CallResult): string {
	const diagnostics = diagnosticsOf(result);
	const content = messageOf(result)?.content ?? [];
	const parts = typeof content === "string" ? [{ type: "text", text: content }] : content;
	// Durable appends the diagnostics, rendered for the model, as the content's last text: not the tool's output.
	const own = (diagnostics.length === 0 ? parts : parts.slice(0, -1))
		.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
		.join("\n")
		.trimEnd();
	if (own !== "" || !callFailed(resultStatus(result))) return own;
	return diagnostics
		.filter((each) => each.severity === "error")
		.map((each) => each.message)
		.join("\n");
}

/**
 * A settled script's calls as code mode's result lists them (`details.calls`, its schema); none for a call that isn't
 * a settled script (another tool's details are its own) or a list without them.
 */
export function listedCalls(name: string, result: CallResult | undefined): readonly ListedCall[] | undefined {
	if (name !== CODEMODE_TOOL || result === undefined) return undefined;
	const calls = (messageOf(result)?.details as { calls?: unknown } | null | undefined)?.calls;
	return Array.isArray(calls) ? (calls as readonly ListedCall[]) : undefined;
}

/** A result entry's diagnostics (Durable's `pi.tool-result` data). */
export function diagnosticsOf(result: CallResult): readonly CallDiagnostic[] {
	const diagnostics = (result.data as { diagnostics?: unknown } | null | undefined)?.diagnostics;
	return Array.isArray(diagnostics) ? (diagnostics as readonly CallDiagnostic[]) : [];
}

function messageOf(result: CallResult): ResultMessage | undefined {
	return result.model?.[0] as ResultMessage | undefined;
}
