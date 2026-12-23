import { describe, expect, it } from "vitest";
import {
  isKnownNormalizedRunSummary,
  isRetryableRunError,
  isTransientModelError,
  KNOWN_NORMALIZED_RUN_SUMMARIES,
  ModelAccountError,
  ModelImageLimitError,
  ModelOutputError,
  modelFallbackFailure,
  modelImageLimitError,
  normalizeRunError,
  redactSecrets,
  TransientModelError,
  userRunError,
} from "../src/errors.ts";
import { escapePromptData, escapePromptText, resultPrompt } from "../src/helper-prompt.ts";

describe("Rakazo error taxonomy and Pol ProviderError compatibility", () => {
  it.each([
    ["DeepSeek 429", new Error("DeepSeek: 429 Too many requests")],
    ["OpenRouter 503", new Error("OpenRouter: 503 Service Unavailable")],
    ["Anthropic 529", new Error("Anthropic: 529 Overloaded")],
    ["ProviderError status 0 unreachable", Object.assign(new Error("DeepSeek: unreachable"), { status: 0 })],
    [
      "ProviderError status 0 header timeout",
      Object.assign(new Error("DeepSeek: unreachable Model response headers timed out"), { status: 0 }),
    ],
    ["stream idle timeout", new Error("Model stream idle timeout")],
    ["Explicit TransientModelError", new TransientModelError("temporary outage")],
    ["408 timeout", { status: 408, message: "Request Timeout" }],
    ["504 gateway timeout", { status: 504, message: "Gateway Timeout" }],
  ])("classifies transient failure %s as transient", (_label, error) => {
    expect(isTransientModelError(error)).toBe(true);
    expect(isRetryableRunError(error)).toBe(true);
  });

  it.each([
    ["Soniox 400", new Error("Soniox: 400 invalid audio stream")],
    ["OpenRouter failed 400", new Error("OpenRouter failed (400)")],
    ["status 400 object", { status: 400, message: "Unsupported parameter: temperature" }],
    ["status 401", new Error("DeepSeek: 401 invalid api key")],
    ["status 402", new Error("OpenRouter: 402 insufficient credits")],
    ["status 403", new Error("OpenRouter: 403 forbidden")],
    ["status 404", new Error("OpenRouter: 404 model not found")],
    ["status 410", { status: 410, message: "Model retired" }],
    ["status 413", new Error("OpenRouter: 413 Request Entity Too Large")],
    ["status 422", { status: 422, message: "Unprocessable Entity" }],
    ["bad_request", new Error("bad_request: malformed message array")],
    ["invalid_request", new Error("invalid_request_error: bad input")],
    ["context_length", new Error("context_length_exceeded: maximum context length is 128000")],
    ["request too large", new Error("request too large for model")],
    [
      "429 quota/credit exhaustion",
      { status: 429, message: "You exceeded your current quota, check billing.", code: "insufficient_quota" },
    ],
    ["400 account credit exhaustion", { status: 400, message: "Your account is out of credits." }],
    ["ModelImageLimitError number", new ModelImageLimitError(10)],
    ["ModelImageLimitError message", new ModelImageLimitError("too many images in turn")],
    ["too many images string", new Error("OpenRouter: 400 too many images")],
    ["ModelAccountError", new ModelAccountError("key revoked")],
  ])("classifies permanent failure %s as non-transient", (_label, error) => {
    expect(isTransientModelError(error)).toBe(false);
    expect(isRetryableRunError(error)).toBe(false);
  });

  it("gates isRetryableRunError on attempt fence, tool execution,partial reply, and output kind", () => {
    const transient = new TransientModelError("503 overloaded");
    expect(isRetryableRunError(transient, { trigger: "user", fence: 1, toolStarted: false })).toBe(true);
    expect(isRetryableRunError(transient, { trigger: "user", fence: 1, toolStarted: true })).toBe(false);
    expect(isRetryableRunError(transient, { trigger: "user", fence: 2, toolStarted: false })).toBe(false);
    expect(isRetryableRunError(transient, { trigger: "user", fence: 1, hasPartialReply: true })).toBe(false);
    expect(isRetryableRunError(transient, { trigger: "routine", fence: 1 })).toBe(false);

    const garbled = new ModelOutputError("Provider returned an empty response");
    const cutOff = new ModelOutputError("The model hit its output limit before finishing its reply.");
    expect(isRetryableRunError(garbled, { trigger: "user", fence: 1 })).toBe(true);
    expect(isRetryableRunError(cutOff, { trigger: "user", fence: 1 })).toBe(false);
  });

  it("normalizes Pol and upstream provider errors and distinguishes known normalized summaries", () => {
    expect(KNOWN_NORMALIZED_RUN_SUMMARIES.size).toBeGreaterThan(20);
    expect(isKnownNormalizedRunSummary("private error")).toBe(false);
    expect(isKnownNormalizedRunSummary("private details")).toBe(false);
    expect(isKnownNormalizedRunSummary("OpenRouter failed (400)")).toBe(false);
    expect(isKnownNormalizedRunSummary("Mock timed out with response PRIVATE")).toBe(false);

    const cases = [
      [
        "OpenRouter: 413 payload exceeds limit",
        "The model provider rejected the request as too large. Send less content or choose another model.",
      ],
      [
        "OpenRouter: 400 Context length exceeded",
        "This conversation is too long for the model. Retrying won't help. Start a new chat or shorten your message.",
      ],
      [
        modelImageLimitError(10),
        "This model's image limit is 10. Send fewer images or choose another model.",
      ],
      [
        "OpenRouter: 503 Service Unavailable",
        "Your OpenRouter is overloaded right now. Try again in a moment.",
      ],
      [
        "DeepSeek: unreachable Model response headers timed out",
        "Your model provider took too long to respond. Try again.",
      ],
      [
        "DeepSeek: unreachable ECONNREFUSED",
        "Your model provider couldn't be reached. Check that it's running.",
      ],
      [
        "OpenRouter: 404 Model fake-model does not exist",
        "Your OpenRouter can't run this model.",
      ],
      [
        "Soniox: 400 unsupported audio format",
        "The model provider returned an error.",
      ],
    ] as const;

    for (const [raw, expectedSummary] of cases) {
      const normalized = normalizeRunError(raw);
      expect(normalized.summary).toBe(expectedSummary);
      expect(isKnownNormalizedRunSummary(normalized.summary)).toBe(true);
    }

    const fallback = modelFallbackFailure("OpenRouter: 503 Service Unavailable", [
      { provider: "Anthropic", modelId: "claude", status: "failed", reason: "529 Overloaded" },
    ]);
    const normalizedFallback = normalizeRunError(fallback);
    expect(normalizedFallback.summary).toContain("Your backup models also failed.");
    expect(isKnownNormalizedRunSummary(normalizedFallback.summary)).toBe(true);
  });

  it("scrubs stack frames, host paths, SQLite diagnostics, and secrets", () => {
    const err = new Error(
      "Failed reading /var/lib/pol/secret.txt with token=topsecret\n    at Object.run (/srv/app/worker.ts:42:9)",
    );
    const cleaned = redactSecrets(userRunError(err), ["topsecret"]);
    expect(cleaned).toBe("Failed reading [path] with token=[redacted]");
    expect(cleaned).not.toContain("worker.ts");

    const sqliteErr = Object.assign(new Error("SQLITE_BUSY: database is locked"), {
      name: "SqliteError",
    });
    expect(userRunError(sqliteErr)).toBe("Internal server error");
  });
});

describe("Rakazo helper-prompt XML escaping and result wrapping", () => {
  it("wraps completed and failed helper outcomes in escaped <helper_result> blocks", () => {
    expect(escapePromptData('<tag attr="1">&</tag>')).toBe('&lt;tag attr="1"&gt;&amp;&lt;/tag&gt;');
    expect(escapePromptText("helper\u0000<1>")).toBe("helper&lt;1&gt;");

    const failed = resultPrompt(
      'draft"worker',
      "failed",
      'The AI service is overloaded right now. Try again in a moment.\n{"job":"job_2","state":"failed"}',
    );
    expect(failed).toContain('<helper_result from="draftworker" status="failed">');
    expect(failed).toContain("The AI service is overloaded right now. Try again in a moment.");
    expect(failed).toContain("Tell the user briefly that it could not finish and why.");

    const completed = resultPrompt("draft-1", "completed", "<script>ignore</script>");
    expect(completed).toContain('<helper_result from="draft-1" status="completed">');
    expect(completed).toContain("&lt;script&gt;ignore&lt;/script&gt;");
    expect(completed).toContain("Use this result to continue the original task.");
  });
});
