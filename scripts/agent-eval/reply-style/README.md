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
