// Whether one Bot may start with another Bot by `send`, `answer` or `stop`, or reply to it with a `send`, decided from
// facts the host read. Pure: one function over plain data, so every rule is a row of a table in its test.
//
// Starting needs a network in effect at both, and either the same network with the target's inbox open, or the sender
// being Admin at the target, which passes the network and the inbox. A reply needs none of that: one grant left from a
// message the target sent, and only for `send`. The target must be another live Bot.
//
// Adapted from pi `apps/roam/plugins/agent-to-agent/rules.ts`; README.md lists the changes.

/** A Bot's inbox: `open` takes messages, `replies` only answers to messages it sent. */
export type Inbox = "open" | "replies";

/** What the host does for another Bot: `send` (which may be a reply), `answer` or `stop`. */
export type Verb = "send" | "answer" | "stop";

/** The other Bot as the host reads it now. */
export type Target =
	/** No live Bot of that name: removed or never made. */
	| { readonly kind: "gone" }
	/** A live Bot: its name, its network (`undefined`: none), its inbox, and whether the sender is Admin there now. */
	| {
			readonly kind: "live";
			readonly name: string;
			readonly network: string | undefined;
			readonly inbox: Inbox;
			readonly admin: boolean;
	  };

/** What one call asks: its verb, the caller's network, whether it names the caller itself, and the target. */
export type Facts = {
	readonly verb: Verb;
	/** The network the caller starts in. */
	readonly network: string;
	/** Whether the target is the caller itself. */
	readonly self: boolean;
	readonly target: Target;
	/** Whether the target sent the caller a message it has not yet replied to (a grant left). */
	readonly grant: boolean;
};

/** Why a call is refused, one per rule. */
export type Refusal = "self" | "gone" | "no-thing" | "other-network" | "replies-only";

/** What the host does with a call: start (a message, or a read or a stop), spend a reply, or refuse. */
export type Decision =
	| { readonly kind: "start" }
	| { readonly kind: "reply" }
	| { readonly kind: "refused"; readonly why: Refusal };

/** Decides a call by the rules (see the file's head). */
export function decide({ verb, network, self, target, grant }: Facts): Decision {
	if (self) return refused("self");
	if (target.kind === "gone") return refused("gone");
	const starts = startRefusal(network, target);
	if (starts === undefined) return START;
	return verb === "send" && grant ? REPLY : refused(starts);
}

/** Why live `target` can't be started with from network `network` (`undefined`: it can). */
export function startRefusal(network: string, target: Extract<Target, { kind: "live" }>): Refusal | undefined {
	if (target.network === undefined) return "no-thing";
	if (target.admin) return undefined;
	if (target.network !== network) return "other-network";
	return target.inbox === "open" ? undefined : "replies-only";
}

const START: Decision = { kind: "start" };

const REPLY: Decision = { kind: "reply" };

/** A refusal for `why`. */
function refused(why: Refusal): Decision {
	return { kind: "refused", why };
}

/** The words of refusal `why` for a call about Bot `target`, for the agent that made it. */
export function refusalText(why: Refusal, target: string): string {
	switch (why) {
		case "self":
			return "message_bot: that is this Bot itself";
		case "gone":
			return `message_bot: there is no Bot ${target}`;
		case "no-thing":
			return `message_bot: ${target} takes no messages from other Bots`;
		case "other-network":
			return `message_bot: ${target} is in another network than this Bot`;
		case "replies-only":
			return `message_bot: ${target} takes no further message from this Bot in this exchange. Finish here.`;
	}
}
