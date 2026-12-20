# Reply style

Use Node 24 from the Pol root. The offline check loads the six upstream scenarios, ten Chinese scenarios, seven labelled anchors and both scoring rubrics. It never starts a model.

```sh
node scripts/agent-eval/reply-style/check.ts --offline
npx vitest run scripts/agent-eval/reply-style
```

## Provenance

[elie222/rakazo, d4db656ac589f1cd03ea3c2bb4ed189f4f92517d](https://github.com/elie222/rakazo/blob/d4db656ac589f1cd03ea3c2bb4ed189f4f92517d/packages/testkit/src/evals/suites/reply-style.ts) is distributed under the [Apache License, Version 2.0](upstream/LICENSE). The upstream NOTICE addresses third-party imports outside this slice.

- `upstream/reply-style.ts` adapts the two rubrics, evidence helpers, observations, six scenarios and seven labels. Pol extracts the observation callback, publishes the raw scenarios and replaces testkit-specific types and scheduling. The rubric strings and expected labels stay fixed.
- `suite.test.ts` adapts the examples in the adjacent upstream `reply-style.test.ts`. `check.ts` implements the external case schema with strict object fields, distinct IDs, nonblank prompts and relative file paths. It reads either UTF-8 JSONL or an array of objects.
- `fixtures/zh-v1.jsonl` adds six matched Chinese prompts and four Pol prompts. The generation model sees the conversation, request and file tools. Only the judge sees the expected outcome.

## Run a comparison

```sh
reports=$(mktemp -d)
suite=scripts/agent-eval/reply-style
node "$suite/run.ts" --dry-run --modes chat,messages --trials 2 --out "$reports/plan"
```

The plan records 64 generations, 128 expected verdicts and seven calibration labels. Tool steps and retries add inference requests. A dry run creates a manifest only. The Vitest suite runs an isolated Pi host against local responses, including reports, clarification options, scoped read-only files, model accounting and evidence validation. Neither operation makes paid requests.

Live calls require separately authorized funds. Set `EVAL_BASE_URL` to the HTTPS OpenAI-compatible base through the API version and provide `EVAL_API_KEY`. Use conservative USD upper rates `EVAL_INPUT_PER_MILLION` and `EVAL_OUTPUT_PER_MILLION`. A second endpoint requires both `EVAL_JUDGE_BASE_URL` and `EVAL_JUDGE_API_KEY`. Supply `EVAL_JUDGE_INPUT_PER_MILLION` and `EVAL_JUDGE_OUTPUT_PER_MILLION` to override the default rates. Use a provider-side spending cap for hard billing enforcement. The local reservation assumes the supplied rates include all fees. No real VM runs.

```sh
node "$suite/run.ts" --live --trials 2 --parallel 1 --model "${EVAL_MODEL:?}" --judge "${EVAL_JUDGE:?}" \
  --budget-usd "${EVAL_USD:?}" --max-requests 782 --out "$reports/pair"
node "$suite/compare.ts" --paired "$reports/pair" --out "$reports/review"
```

For a pilot add `--case reply-style-quick-question --trials 1` in place of the full trial count. Use a fresh path for every run. Allow up to four simultaneous pairs. Each task has a 240-second timeout including verdicts. Each model request reserves 65,536 input tokens and up to 4,096 output tokens for replies or 800 for judging. The runner rejects oversized payloads and missing usage, records provider fees when present, and labels rate-based estimates. It checks estimated minimum pair headroom before starting and reserves each call before dispatch. A budget stop can leave incomplete evidence. Preserve it for diagnosis.

## Interpret evidence

1. Calibration must agree on all seven labels. The model never gets expected outcomes, labels or previous arms' replies. A fresh local Pi store serves each arm. The planner rotates order across trials. Role-tagged fixture history enters the model input. The file tool exposes only the current scenario's read-only in-memory files.
2. Demos projects the authenticated snapshot twice. The report records ordered bubbles, visible report content, confirmed tools, pending question with options, deterministic faults and model receipts. Time is measured to committed events and to the final service read. The first substantive event means a final reply, delivered page or question. Browser paint times need a separate browser check. Page integrity is checked before taking the 20,000-code-unit judge sample.
3. The comparison rejects incomplete pairs, different batches, mismatched fixture versions and model drift. It reports the two semantic verdicts and delivery faults separately. Combined success requires both judgments and no delivery faults. Read `comparison.json` for language splits, raw small samples, slow jobs over twelve seconds, costs and candidate disagreements. Audit the original `runs.jsonl` before treating any sampled page as complete.
4. Give a reviewer only `blind.json`. Keep `key.json` separate until the preference and reason are recorded. Review all disagreements and current business scenarios outside the automatic scores. The comparison has no deployment side effects.
