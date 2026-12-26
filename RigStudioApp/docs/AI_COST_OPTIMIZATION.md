# AI cost control — RigStudio 0.4.25

User request, 25 October 2026: reduce API spending while preserving the complete
catalogue and rig quality; expose cost per action and prepare a tested release.

## Changes

The configured model, reasoning settings, 10,000-token output allowance, complete
eligible catalogue and native validation rules are preserved. No musical models,
parameters, options, descriptions or provenance are removed to save tokens.

For OpenAI GPT-5.6 and GPT-6 model families, the full catalogue now precedes the
changing request. The stable developer message ends with an explicit prompt-cache
breakpoint using a 30-minute TTL. Musical description, rig, resources, destination,
variant and correction follow that breakpoint. Allowed equipment IDs retain the
existing per-variant eligibility rules. Tests compare the actual request prefix
byte for byte between variants and corrections and reconstruct catalogue fields.
Older/custom model names and Anthropic retain their compatible request format.

Completed web research is reused for 30 minutes for an identical musical subject,
provider, model and language. Rig name, description, type, tags and notes participate
in that identity; editing block parameters alone does not change the subject.
The receipt keeps the full response text and source URLs, rather than a shortened
musical summary. A new subject, changed identity or expired receipt requires fresh
research. Each variant still receives the original source rig; the first generated
variant is never substituted for it. Reuse and research date are stated in the rig
notes, localized in all seven languages.

Research receipts stay in process memory (20 entries, at most 512 KiB each).
Restarting RigStudio clears them; changing provider or model uses a different key. No research
receipt is accepted without a completed actual search and source URLs. The existing
single correction limit remains; no automatic network retry has been added.

## Cost per action

The most recent action's estimated cost appears in the rig workspace. Open
**Settings / Paramètres → AI usage / Consommation IA** for its history and details.
One user action groups its provider attempts, internal/NAM variants and correction.
Rejected responses remain counted because rejection does not imply free usage.

Each attempt records provider/model, status, reported input/output tokens, cache
reads and writes, reasoning tokens already included in output, and web-search count.
The UI sums known values only. Missing usage, unsupported prices or uncertain
completion are shown as **unknown** or **incomplete**, never converted to zero.
Amounts use four decimal places so small charges remain visible. HTTP failures
without reported usage have unknown cost. Historical generations and other apps
are not imported or attributed to RigStudio.

Receipts contain no prompt, response body, credentials or API error text. They live
under `ai-usage/` in RigStudio's data directory, one JSON file per action. Generation
traces remain a separate existing feature. The action is persisted before calling
the provider; updates use atomic replacement and fsync. Interrupted actions recover
as incomplete after restart. Symlink/hardlink destinations and malformed records
are refused. A failed receipt write does not replay the provider call. The journal
is bounded at 10,000 actions, 16 attempts per action and 128 KiB per receipt; reaching
the action limit stops new paid work instead of silently dropping accounting.

## Price assumptions

Price table `openai-2026-10-25-v1`, USD per million tokens:

| Model | Ordinary input | Cache read | Output |
|---|---:|---:|---:|
| GPT-5.6 Terra | 2.00 | 0.20 | 12.00 |
| GPT-6 Luna | 0.10 | 0.01 | 0.50 |
| GPT-6.1 Sol | 2.00 | 0.10 | 10.00 |
| GPT-6 Astra | 10.00 | 1.00 | 50.00 |

The calculation partitions input into ordinary input, cache reads and cache writes.
It does not bill all input a second time. Cache writes cost 1.25 times ordinary input
for 30 minutes or 2.5 times for 12 hours. If the provider reports a write total without
TTL subdivisions, the request/default TTL supplies the allocation and the receipt
records that assumption. Reasoning tokens are not added again to output tokens.
Web searches add USD 0.01 per reported call; billed search-content tokens are already
part of input usage. Supported service-tier and long-context multipliers are applied.
Unknown models, Anthropic prices, unknown tiers and other unpriced tools remain unknown.

References checked on 25 October 2026:
[OpenAI pricing](https://developers.openai.com/api/docs/pricing),
[prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching),
[web search](https://developers.openai.com/api/docs/guides/tools-web-search).
This is a local dated estimate, not an invoice. Provider billing, later price changes,
credits and taxes can differ. Update the versioned price table when rates change;
existing receipts retain their original estimate.

## Verification and limits

Offline tests cover lossless catalogue transport, stable prefixes, research reuse
and expiry, preservation of the original musical source between variants, legacy
payload compatibility, seven-language notes, token partitioning, service tiers,
rejected/corrected calls, unknown costs, deduplication, concurrency, crash recovery,
write failures and protection against secret/content persistence.

The Electron UI smoke uses an isolated data directory and synthetic provider
responses. It checks two variants as one priced action, provider failure as unknown,
history after reload and the latest-action banner. Release verification requires
the usage IPC in main/preload, UI markers, clean committed source provenance and
matching packaged artifacts; private accounting directories are excluded.

No paid provider call or hardware write is needed for these tests. The complete
catalogue and validation invariants are verified; musical/audio quality and actual
billed savings require observation on real use. Cache hits depend on provider
routing and request timing. A stable prefix enables reuse but does not guarantee
a hit. The first request still pays for its complete context. No percentage saving
is claimed by this release.

Validation on Windows, 25 October 2026:

- TypeScript: 434 passed, 2 skipped, 0 failed. Skips: absent private PRST corpus
  and unavailable OS file-symlink privilege. Dedicated ledger link tests pass.
- Release-payload verification tests: 13 passed. Type checking and translations
  pass for all seven languages.
- Native snapshot: 25 source files verified. Bundled worker: 128 files,
  28,403,745 bytes; isolated verification passed without hardware requests.
- Electron smoke: HeadRush and GP-150 each compile two variants and report one
  action with two attempts, USD 0.00462 from fixture usage. A synthetic HTTP 503
  produces unknown cost; reloading preserves all three actions. No paid call,
  unexpected network request or device write occurred.
- Evidence: `artifacts/tests-0.4.25.log`,
  `artifacts/native-isolation-daee16ec-2bdf-4ed8-9df7-edd82bc5de6e/proof.json`,
  `artifacts/adaptation-actions-ui-743e73b4-f406-4469-b439-824d64709a8c/`.
