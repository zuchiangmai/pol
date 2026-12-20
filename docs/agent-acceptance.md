# Agent delivery and AI costs

A person can use a city-owned Bot without spending the city's allowance. The authenticated requester pays for their own work. A scheduled article uses the city's DID. Both use the same ledger. The city account and an optional ceiling across all accounts have separate limits.

In **Embassy → Quota → AI Budgets**, choose a person, role, or city, preview who would be affected and save a change for this month or next month. A role sets an allowance for each eligible member. A personal amount overrides it. Among several applicable roles the largest amount wins. Zero pauses spending. Clearing an override restores inheritance. Without an applicable amount the service limits still apply. A monthly allowance also leaves daily service, provider and execution limits in place.

Coordinators can preview and save their own monthly amount. Temporary credit still requires another coordinator. When the first rule takes effect, the city account needs its own budget to continue paid work. The citywide ceiling covers all accounts, including the city itself.

For a single account, the amount available is its effective allowance minus spending, reservations and positive amounts pending review, with a minimum of zero. An imported ZuTalk entry can represent an entire month of service. Under **AI Usage → Charges**, check the service, purpose and units. An imported transcription total can remain pending when individual receipts are missing. Compare it with provider records before treating it as settled spending.

A requester can open **AI Usage** in service settings, open a task and inspect retries, images and other steps. Input size helps identify a large tool response. Bytes, model tokens, audio seconds and dollars are distinct units. An interrupted task can have a real cost. Inspect existing work before following up on an uncertain write.

## Reproduce the acceptance case

See [Run a workflow in Demos](agent-workflows.md) for the steps a requester takes in a live task.

Run the following from the repository root.

```sh
npx vitest run packages/svc-agent/test/acceptance market/demos/test/content-acceptance.test.ts
```

The [Content case](../packages/svc-agent/test/acceptance/content.test.ts) uses the test Pi VM, the Agent gate, signed archive fixtures, local storage, a temporary on-disk quota ledger and scripted HTTP responses. It requires no live credentials. A personal request to a city Bot asks for three illustrated articles with sources. The first provider returns 429. A fallback answers, the Bot asks a question, and the host remounts. The answer arrives in the next UTC month. Each article must contain the expected source and a readable image whose bytes match its identifier. Replaying the original client request must add no calls.

| Synthetic observation | Month 1 | Month 2 | Whole task |
|---|---:|---:|---:|
| Attempts including the refusal | 3 | 10 | 13 |
| Paid chat responses | 2 | 7 | 9 |
| Paid images | 0 | 3 | 3 |
| Net personal cost in USD millionths | 44 | 36,154 | 36,198 |
| City account cost | 0 | 0 | 0 |

The fixture prices a text response at 22 millionths and an image at 12,000 millionths. It uses provider-specific receipt fields and checks all 12 paid receipts under a peak tariff. The [device case](../market/demos/test/content-acceptance.test.ts) covers review and adoption. These tests do not exercise a paid provider or a remote VM.

## Check a UTC month

Use a private snapshot of one host root that includes the city's quota database under `quota/` and Pi's task and conversation database at `agent/durable.sqlite`. Preserve SQLite sidecars where necessary or use completed SQLite backups. Use snapshots from the same cutoff. The two databases have independent transactions. A snapshot taken while a task is still running may show pending work.

```sh
node --experimental-strip-types packages/svc-agent/test/acceptance/audit.ts \
  "$MONTH" "$CITY_DID" "$SNAPSHOT_ROOT" "$RECEIPTS_JSON"
```

Set `MONTH` to a UTC month such as `2026-12`. Omit the fourth argument if no supplier export is available. Then `supplier` is null. The [audit](../packages/svc-agent/test/acceptance/audit.ts) opens both databases read-only. It prints aggregates without prompts, member names, DIDs, task IDs or receipt IDs. Keep the source databases and invoice files private.

Supply a JSON array of unique provider and receipt pairs. Normalize to the same currency, city, reservation month and rounding rules as the ledger. Include adjustments in the net amount and combine repeated lines for a receipt before importing. One microdollar is one millionth of a US dollar.

```json
[{"provider":"example","receipt":"response-1","micros":22}]
```

| Section | How to interpret it |
|---|---|
| `calendar` | Attempts reserved in that month across AI services. Gross cost plus signed adjustments gives net. Holds and pending ceilings still occupy budget. Counts include zero-value records. `unmatched` counts settled entries without receipt IDs. `estimated` counts settled estimates. |
| `breakdown` | Service and purpose totals including token components and measured input sizes. Missing byte measurements remain null. Cache and reasoning fields can overlap provider totals. |
| `cohort` | Agent tasks first accepted by this city during that month. Their costs follow them across months. A verified task needs a completed run and a passing check for the latest goal. Draft count uses that check's references. A second run includes approval continuations as well as retries. |
| `supplier` | Each matching provider and receipt pair is compared once. `matchedDelta` is the supplier amount minus net ledger cost for matched pairs. Check both missing counts and the mismatch count even when the signed delta is zero. |

Cost per verified task includes unsuccessful work in the numerator. Cost per draft uses the spend of tasks whose latest goal asks for drafts. The ratios stay null while the relevant cohort has unsettled attempts or no verified output. Delivery time is measured from acceptance, including human waits. `approvalWaitMs` measures each answered approval from the preceding pause on that job and task to acceptance of its answer. Unanswered requests have no sample. The first-draft sample includes only verified drafts with a matching delivery event. Percentiles use the nearest rank. Scheduled writer costs appear in the calendar. Only work with a durable Agent input belongs to the task cohort.

## Investigate discrepancies

1. Check `accountMismatches` and `adjustmentMismatches`. The audit rebuilds account and city-wide totals from calls and sums corrections once per call. Inspect any nonzero count before relying on the balances.
2. Review `staleHolds` at 15 minutes, unresolved entries aged 24 hours in `overdue`, paid failures and settlements above the reserved amount. A missing usage response may still be chargeable. Do not resend the request to reconstruct the price.
3. Compare the original provider records. Check receipts missing on either side, estimates and refunds. A missing invoice, missing receipt ID or unresolved attempt limits what this comparison can prove.
4. Keep the original reservation month and payer. Use the ledger's settlement or adjustment operation with the original evidence and a unique correction reference. The audit never settles, refunds, replays a task or edits a balance. Recheck the same period from a fresh snapshot.
