import { asFailure, ProviderError, type ServiceIssue, SvcFailure } from "@pol/svc-kit";
import {
  isKnownNormalizedRunSummary,
  isModelCredentialRejected,
  isTransientModelError,
  isUnreachableModelServerError,
  ModelAccountError,
  ModelImageLimitError,
  ModelOutputError,
  modelImageLimitError,
  normalizeRunError,
  providerRejection,
  redactSecrets,
  sanitizeSensitiveText,
  TransientModelError,
  userRunError,
} from "rakazo-context/errors";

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
  images: ["busy", "failed", "The assistant cannot read images right now. Send the text or contact a coordinator."],
  provider_setup: ["busy", "failed", "The city needs access to the AI service. Ask a coordinator to check the connection."],
  provider_payment: ["busy", "failed", "The city's AI provider account needs funds. Contact a coordinator."],
  provider_busy: ["busy", "failed", "The AI service is busy. Try again later."],
  provider: ["busy", "failed", "The AI service could not complete this request. Try again later."],
  empty_answer: ["busy", "failed", "The AI service returned no answer. Try again later."],
  tool: ["busy", "failed", "A tool failed. Check its inputs and access, then try again."],
  aborted: ["busy", "failed", "The assistant aborted the response. Review the latest work before trying again."],
  incomplete: ["busy", "failed", "The assistant returned no final answer. Review the latest work before trying again."],
} as const;

export const PROVIDER_REQUEST_TOO_LARGE_MESSAGE =
  "The AI service rejected the request as too large. Shorten the message or send fewer attachments.";
const PROVIDER_IMAGE_LIMIT_MESSAGE = "The request includes too many or oversized images. Send fewer or smaller images.";
export const PROVIDER_OVERLOADED_MESSAGE = "The AI service is overloaded right now. Try again later.";
const PROVIDER_TIMEOUT_MESSAGE = "The AI service took too long to respond. Try again later.";
const PROVIDER_UNREACHABLE_MESSAGE = "The AI service could not be reached. Try again later.";
const PROVIDER_MODEL_UNAVAILABLE_MESSAGE = "The requested AI model is unavailable. Ask a coordinator to check the model configuration.";
const PROVIDER_INVALID_REQUEST_MESSAGE = "The AI service rejected this request as invalid. Check the input or model settings.";
const PROVIDER_UNUSABLE_OUTPUT_RETRY_MESSAGE = "The AI service returned an unusable response. Try again later.";
const PROVIDER_UNUSABLE_OUTPUT_MESSAGE =
  "The AI service could not generate a response for this request. Rephrase the request and try again.";

export const INTERRUPTION_MESSAGES: readonly string[] = [
  ...Object.values(reasons).map(([, , text]) => text),
  PROVIDER_REQUEST_TOO_LARGE_MESSAGE,
  PROVIDER_IMAGE_LIMIT_MESSAGE,
  PROVIDER_OVERLOADED_MESSAGE,
  PROVIDER_TIMEOUT_MESSAGE,
  PROVIDER_UNREACHABLE_MESSAGE,
  PROVIDER_MODEL_UNAVAILABLE_MESSAGE,
  PROVIDER_INVALID_REQUEST_MESSAGE,
  PROVIDER_UNUSABLE_OUTPUT_RETRY_MESSAGE,
  PROVIDER_UNUSABLE_OUTPUT_MESSAGE,
];

const DYNAMIC_SAFE_REASON_PATTERNS: readonly RegExp[] = [
  /^(?:Your|The city's own|The city-wide) monthly AI budget (?:is paused\. Contact a coordinator to restore access\.|has funds set aside for unconfirmed usage\. Try again later\.|has funds reserved for other requests\. Wait for them to finish, then try again\.|is used up\. Try again next month \(UTC\) or ask a coordinator for more funds\.)$/,
  /^The estimate exceeds (?:your remaining monthly AI budget|the city's remaining AI budget|the remaining city-wide AI budget)\. Ask for a smaller part or contact a coordinator\.$/,
  /^(?:Your daily assistant access is paused\. Contact a coordinator\.|Daily assistant access is paused city-wide\. Contact a coordinator\.)$/,
  /^(?:Your|The city-wide) daily assistant limit has been reached\. Try again after midnight UTC\.$/,
  /^Time ran out\. The latest files couldn[\u2019']t be saved\. Review your work before continuing\.$/,
  /^The assistant reached a processing limit\. Send a new message with the next part to work on\.$/,
];

export function isSafeInterruptionReason(reason: string): boolean {
  const trimmed = reason.trim();
  if (!trimmed) return false;
  if (INTERRUPTION_MESSAGES.includes(trimmed)) return true;
  if (isKnownNormalizedRunSummary(trimmed)) return true;
  return DYNAMIC_SAFE_REASON_PATTERNS.some((pattern) => pattern.test(trimmed));
}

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

function classifyProviderError(error: unknown, explicitStatus?: number, secrets: readonly string[] = []): AgentInterruption {
  if (error instanceof ModelImageLimitError) {
    return new AgentInterruption("images", error.limit !== undefined ? modelImageLimitError(error.limit) : PROVIDER_IMAGE_LIMIT_MESSAGE);
  }
  const details = sanitizeSensitiveText(redactSecrets(userRunError(error), secrets));
  const normalized = normalizeRunError(details);
  const rejection = providerRejection(details);
  const status = explicitStatus ?? normalized.status ?? rejection.status;

  if (status === 413 || rejection.requestLimit === "request") {
    return new AgentInterruption("provider", PROVIDER_REQUEST_TOO_LARGE_MESSAGE);
  }
  if (/\btoo[ _-]many[ _-]images\b|\bimage[ _-](?:limit|too[ _-]large)\b/i.test(details)) {
    return new AgentInterruption("images", PROVIDER_IMAGE_LIMIT_MESSAGE);
  }
  if (isKnownNormalizedRunSummary(normalized.summary) && normalized.summary.startsWith("This model's image limit is ")) {
    return new AgentInterruption("images", normalized.summary);
  }
  if (rejection.requestLimit === "context" || rejection.requestLimit === "output" || normalized.kind === "context") {
    return new AgentInterruption("context");
  }
  if (
    status === 401 ||
    status === 403 ||
    normalized.kind === "auth" ||
    normalized.kind === "access" ||
    isModelCredentialRejected(error) ||
    error instanceof ModelAccountError
  ) {
    if (normalized.kind === "credit" || normalized.kind === "spending") {
      return new AgentInterruption("provider_payment");
    }
    return new AgentInterruption("provider_setup");
  }
  if (status === 402 || normalized.kind === "credit" || normalized.kind === "spending" || normalized.kind === "key") {
    return new AgentInterruption("provider_payment");
  }
  if (status === 429 || normalized.kind === "rate") {
    return new AgentInterruption("provider_busy");
  }
  if (status === 404 || status === 410 || normalized.kind === "model") {
    return new AgentInterruption("provider", PROVIDER_MODEL_UNAVAILABLE_MESSAGE);
  }
  if (error instanceof ModelOutputError || normalized.kind === "output") {
    return normalized.retryMayHelp
      ? new AgentInterruption("empty_answer", PROVIDER_UNUSABLE_OUTPUT_RETRY_MESSAGE)
      : new AgentInterruption("provider", PROVIDER_UNUSABLE_OUTPUT_MESSAGE);
  }
  if (
    status === 502 ||
    status === 503 ||
    status === 529 ||
    normalized.retryMayHelp === true ||
    /\boverload|\bover capacity|\btemporarily unavailable|\bservice unavailable|\binstance is draining/i.test(details)
  ) {
    return new AgentInterruption("provider", PROVIDER_OVERLOADED_MESSAGE);
  }
  if (status === 408 || status === 504 || /\btimed?[_ -]?out\b|\btimeout\b|\bETIMEDOUT\b/i.test(details)) {
    return new AgentInterruption("provider", PROVIDER_TIMEOUT_MESSAGE);
  }
  if (
    status === 0 ||
    isUnreachableModelServerError(details) ||
    /^cannot reach\b/i.test(details) ||
    /^[^:\n]{1,60}:\s*unreachable\b/i.test(details)
  ) {
    return new AgentInterruption("provider", PROVIDER_UNREACHABLE_MESSAGE);
  }
  if (error instanceof TransientModelError) {
    return new AgentInterruption("provider", PROVIDER_OVERLOADED_MESSAGE);
  }
  if (
    !isTransientModelError(error) &&
    ((status !== undefined && status >= 400 && status < 500) ||
      /\bbad[_ ]request\b|\binvalid[_ ](?:request|input|argument|parameter)\b/i.test(details))
  ) {
    return new AgentInterruption("provider", PROVIDER_INVALID_REQUEST_MESSAGE);
  }
  return new AgentInterruption("provider");
}

export function serviceInterruption(error: unknown, secrets: readonly string[] = []): AgentInterruption | undefined {
  if (error instanceof AgentInterruption) return error;
  if (
    error instanceof TransientModelError ||
    error instanceof ModelImageLimitError ||
    error instanceof ModelAccountError ||
    error instanceof ModelOutputError
  ) {
    return classifyProviderError(error, undefined, secrets);
  }
  if (error instanceof ProviderError) {
    return classifyProviderError(error, error.status, secrets);
  }
  const failure = error instanceof SvcFailure ? error : asFailure(error);
  if (!(error instanceof SvcFailure) || !failure.issue) return;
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
    case "context":
      if (/\(413\)|\b413\b|request entity too large|payload too large/i.test(failure.message)) {
        return new AgentInterruption("provider", PROVIDER_REQUEST_TOO_LARGE_MESSAGE);
      }
      return new AgentInterruption("context");
    case "provider":
      return classifyProviderError(failure, issue.status, secrets);
    default:
      return new AgentInterruption(issue.kind);
  }
}

export function modelInterruption(error: unknown, secrets: readonly string[] = []): AgentInterruption {
  const fromService = serviceInterruption(error, secrets);
  if (fromService) return fromService;
  if (error instanceof SvcFailure && error.word === "big") {
    return new AgentInterruption("context");
  }
  return classifyProviderError(error, undefined, secrets);
}

export function normalizeAgentRunFailure(error: unknown, secrets: readonly string[] = []): SvcFailure {
  const svcIntr = serviceInterruption(error, secrets);
  if (svcIntr) return svcIntr;
  if (error instanceof SvcFailure) {
    const clean = sanitizeSensitiveText(redactSecrets(error.message, secrets));
    return clean === error.message ? error : new SvcFailure(error.word, clean, error.issue);
  }
  const raw =
    error instanceof Error
      ? error.message.trim() || "the provider failed"
      : typeof error === "string" && error.trim()
        ? error.trim()
        : "the provider failed";
  const scrubbed = sanitizeSensitiveText(redactSecrets(userRunError(error instanceof Error ? error : new Error(raw)), secrets));
  return new SvcFailure("busy", scrubbed);
}
