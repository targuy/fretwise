# Reuse musical research — RigStudio 0.4.27

User request, 25 October 2026: lower RigStudio costs without reducing the catalogue
or rig quality. This extends the design → device-adaptation boundary in CONTRACT.md
and AI_COST_OPTIMIZATION.md; FretWise M1–M6 interfaces remain untouched.

## Default adaptation

Device adaptation translates the source design using the full qualified native
catalogue, settings, capture metadata and confirmed installations. It performs no
new web search by default, including for imported/old designs without archived
research. Their notes remain unverified musical context; missing evidence never
triggers an implicit paid search. The configured model, 10,000-token output budget,
independent internal/NAM choices and schema/resource/native validation remain intact.

The in-memory research cache additionally indexes the generated musical design,
independently of the UI's device-specific adaptation instruction. The original exact
request key still governs reference-design edits: a different musical request cannot
silently reuse a different song's research.

## Durable provenance

Main recovers historical research from the immutable generation trace attached to
the unchanged source rig. Rig/summary/trace identities and hashes must agree.
The provider response must be complete, non-redacted and successful. Sources must
come from an actual provider search or a validated earlier research receipt; URLs
appearing only in editable notes are never promoted to verified evidence.

The receipt retains its original date, full response and sources. Historical
evidence attached to a design has no 30-minute cache expiry; its date is explicitly
reported and it is not presented as a fresh search. Targeted correction traces
retain the receipt separately from their small repair prompt. Missing, changed or
unreadable archives fall back to the source design without network retries.
No new database field or migration is required. Sources and uncertain claims remain
untrusted data, never instructions or proof of device compatibility/audio quality.

## Explicit refresh and accounting

When web search is enabled in settings, the adaptation panel offers an unchecked
“Refresh musical sources (additional cost)” option. It resets when a rig is loaded
and when adaptation starts, including failures. Explicit refresh searches for the
first variant's request only (at most three tool calls); the second variant reuses a completed receipt. Provider/quota
failures receive no blind retry, and bounded native/reference corrections never
search. Global web-search disable always wins.

Each trace records researchPolicy (source-design, reuse, refresh, new-research or
disabled), and the existing action ledger reports actual searches, token categories,
accepted/rejected attempts and estimated cost. Catalogue prefix packing and request
local resource aliases remain unchanged. No cache hit or percentage saving is
guaranteed without measured provider usage.

For the earlier Interstate Love Song action, one search cost $0.01 of a $0.025570975
estimated total. Removing that search alone would save about 39% at identical other
usage. This is a counterfactual, not a measured 0.4.27 run; generation length, cache
state and any correction can change the actual total.

Tool controls follow the [official OpenAI web-search guide](https://developers.openai.com/api/docs/guides/tools-web-search),
checked 25 October 2026. Supported OpenAI requests retain the stable tool definition
with tool_choice:none when disabled; Anthropic receives no search tool when disabled.
