import { asFailure, ProviderError, type ServiceIssue, SvcFailure } from "@pol/svc-kit";

const reasons = {
  daily: ["full", "stopped", "The daily assistant limit has been reached. Try again after midnight UTC."],
  budget: ["full", "stopped", "The monthly AI budget is unavailable. Contact a coordinator."],
  price: ["busy", "stopped", "The cost of this request is unknown. Ask a coordinator to check AI pricing."],
  reservation: ["busy", "stopped", "The assistant could not reserve the cost of this request. Try again later."],
  settlement: ["busy", "stopped", "A charge is unconfirmed. Wait before retrying."],
  no_progress: ["busy", "stopped", "The same tool kept returning the same result. Try a different source or give a new instruction."],
  materials: ["busy", "stopped", "The event source changed or is no longer public. Review the materials before retrying."],
  turn_steps: ["full", "stopped", "This turn reached its step limit. Send a new message with the next step."],
  turn_web: ["full", "stopped", "This turn reached its outbound web call limit. Send a new message with the next source to check."],
  turn_tokens: ["full", "stopped", "This turn reached its processing limit. Send a new message with the next part to work on."],
  turn_time: ["full", "stopped", "This turn reached its time limit. Send a new message with a smaller step."],
  context: [
    "big",
    "stopped",
    "This conversation is too long to process at once. Ask about a shorter section or start from an earlier checkpoint.",
  ],
  output: ["big", "stopped", "The reply reached its output limit. Ask for a shorter section or the next part."],
  truncated: ["big", "stopped", "The response was truncated before delivery. Ask for a shorter section."],
  images: ["busy", "failed", "The assistant cannot read images right now. Send the text or contact a coordinator."],
  provider_setup: ["busy", "failed", "The city needs access to the AI service. Ask a coordinator to check the connection."],
  provider_payment: ["busy", "failed", "The city's AI provider account needs funds. Contact a coordinator."],
  provider_busy: ["busy", "failed", "The AI service is busy. Try again later."],
  provider: ["busy", "failed", "The AI service could not complete this request. Try again later."],
  empty_answer: ["busy", "failed", "The AI service returned no answer. Try again later."],
  tool: ["busy", "failed", "A tool failed. Check its inputs and access, then try again."],
  aborted: ["busy", "failed", "The assistant aborted the response. Review the latest work before trying again."],
  incomplete: ["busy", "failed", "The assistant returned no final answer. Review the latest work before trying again."],
  runtime: ["busy", "failed", "The assistant exited before finishing. Review the latest work before trying again."],
} as const;

export class AgentInterruption extends SvcFailure {
  readonly kind: keyof typeof reasons;
  readonly state: "failed" | "stopped";

  constructor(kind: keyof typeof reasons, message?: string, issue?: ServiceIssue) {
    const [word, state, text] = reasons[kind];
    super(word, message ?? text, issue);
    this.kind = kind;
    this.state = state;
  }
}

export function describeStop(reason: string): string {
  switch (reason) {
    case "token limit reached":
      return "The assistant reached a processing limit. Send a new message with the next part to work on.";
    case "step limit reached":
      return reasons.turn_steps[2];
    case "wall time limit reached":
      return reasons.turn_time[2];
    default:
      return reason;
  }
}

function budgetMessage({ scope, status }: Extract<ServiceIssue, { kind: "budget" }>): string {
  const account = {
    personal: "Your monthly AI budget",
    city: "The city's own monthly AI budget",
    total: "The city-wide monthly AI budget",
  }[scope];
  switch (status) {
    case "paused":
      return `${account} is paused. Contact a coordinator to restore access.`;
    case "pending":
      return `${account} has funds set aside for unconfirmed usage. Try again later.`;
    case "held":
      return `${account} has funds reserved for other requests. Wait for them to finish, then try again.`;
    case "exhausted":
      return `${account} is used up. Try again next month (UTC) or ask a coordinator for more funds.`;
    case "insufficient": {
      const remaining = {
        personal: "your remaining monthly AI budget",
        city: "the city's remaining AI budget",
        total: "the remaining city-wide AI budget",
      }[scope];
      return `The estimate exceeds ${remaining}. Ask for a smaller part or contact a coordinator.`;
    }
  }
}

export function serviceInterruption(error: unknown): AgentInterruption | undefined {
  if (error instanceof AgentInterruption) return error;
  const failure = error instanceof ProviderError ? asFailure(error) : error;
  if (!(failure instanceof SvcFailure) || !failure.issue) return;
  const { issue } = failure;
  switch (issue.kind) {
    case "budget":
      return new AgentInterruption("budget", budgetMessage(issue), issue);
    case "service_limit": {
      const personal = issue.scope === "personal";
      if (issue.paused)
        return new AgentInterruption(
          "daily",
          personal
            ? "Your daily assistant access is paused. Contact a coordinator."
            : "Daily assistant access is paused city-wide. Contact a coordinator.",
          issue,
        );
      return new AgentInterruption(
        "daily",
        `${personal ? "Your" : "The city-wide"} daily assistant limit has been reached. Try again after midnight UTC.`,
        issue,
      );
    }
    case "provider": {
      switch (issue.status) {
        case 401:
        case 403:
          return new AgentInterruption("provider_setup");
        case 402:
          return new AgentInterruption("provider_payment");
        case 429:
          return new AgentInterruption("provider_busy");
        default:
          return new AgentInterruption("provider");
      }
    }
    default:
      return new AgentInterruption(issue.kind);
  }
}

export function modelInterruption(error: unknown) {
  return serviceInterruption(error) ?? new AgentInterruption(error instanceof SvcFailure && error.word === "big" ? "context" : "provider");
}

const externalTools = new Set(["draw_illustration", "web_search", "web_fetch", "transcribe_audio", "synthesize_deck_article"]);

export function toolInterruption(tool: string, error: unknown) {
  return serviceInterruption(error) ?? (externalTools.has(tool) ? new AgentInterruption("tool") : undefined);
}
