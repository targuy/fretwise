# Exact NAM/IR identities — RigStudio 0.4.26

User request, 25 October 2026: prevent a provider from mistyping an installed
capture identifier, constrain choices, and correct only invalid references.

## Incident and boundary

The Interstate Love Song NAM response selected the intended JCM800 capture but
returned `studio:headrush:83b47c9f83bd36f0aca7ec571c80b73d` instead of the supplied
`studio:headrush:83b47c9f83db36f0aca7ec571c80b73d`. The local validator rejected
that nonexistent ID before native compilation or transfer. Its message incorrectly
suggested the resource itself was missing. The installed JCM800 was offered and
eligible; no fuzzy repair or implicit replacement is acceptable.

## Request-local aliases

For HeadRush and GP-150 generation, canonical NAM/IR resource IDs are mapped to
short aliases such as `NAM_001` and `IR_002`. Mapping is deterministic under
inventory reordering, avoids collisions with canonical IDs, and is frozen for the
request and its one possible correction. All catalogue models and capture metadata
remain available. The catalogue prefix is unchanged; resource aliases, eligibility
and per-reader/per-role choice lists belong to the variable context.

Only structured reference fields are encoded. Descriptions, names, URLs, musical
evidence, settings and arbitrary text are not rewritten. Selected blocks,
alternatives and `consideredResourceIds` are decoded locally before existing
validation. Persisted rigs, bindings and successful trace selections retain exact
canonical IDs, so no personal-library migration is required. Exact existing IDs
remain accepted for legacy providers; unknown IDs never get a nearest-match repair.
Reference design and immutable TONE3000 source captures retain their existing format.

The alias mapping never grants installation, eligibility or compatibility. The
decoder rechecks current resources against the original snapshot, including target
binding identity. Removal, installation revocation, binding changes and newly enabled
or added resources cannot redirect an existing alias. A previously retained excluded
capture keeps only the existing occurrence/activation exception; alternatives and
new blocks cannot use that exception.

## Constrained output and local validation

For documented GPT-5.6/6 OpenAI model families, native generations with eligible
resources use a strict Responses JSON schema. One shared enum lists all target
resource aliases, with nullable references for effects without captures. The same
schema is shared by internal/NAM variants because Responses renders it ahead of
the catalogue cache prefix. Internal variants still prohibit every capture via
instructions and local validation. Existing
retained identities remain representable; local per-reader, per-role and occurrence
validation remains authoritative. Native parameter maps travel as arrays of exact
key/value pairs because strict schema objects require fixed keys. They are restored
locally without coercion, rejected duplicate/prototype keys, and passed through the
existing native parameter validators. No setting, model, enum choice or provenance
is clipped to fit a provider limit. Excess structured-schema capacity fails before
the paid call with a clear error.

Older/custom models and Anthropic use the same short aliases with local allowlist
validation, without unsupported provider-specific schema controls. No compatibility
network retry follows an HTTP error. Structured Outputs document reference:
[official OpenAI guide](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses),
checked 25 October 2026. Schema adherence constrains references; it does not prove
musical/audio quality or replace native compilation.

## Single reference-only correction

An invalid selected reference, alternative or considered-resource reference produces
typed issues with exact paths and allowed aliases. If compatible choices remain and
no correction has been used, the next request contains only the original candidate,
invalid paths and complete metadata for their permitted choices. It has no web-search
tools or catalogue prefix. Supported OpenAI requests use explicit caching with no
breakpoint to avoid caching a disposable repair candidate. It must return:

```json
{"resourceFixes":[{"path":"blocks[1].resourceId","resourceId":"NAM_001"}]}
```

The provider chooses explicitly. The application accepts only one fix per reported
path and only its allowed aliases. Unknown fields, duplicate/missing fixes, changes
to valid captures, settings or topology, and prototype/path escapes are rejected.
After applying the patch to a clone, it resolves canonical identities and reruns the
full schema, eligibility, resource-chain and native checks. A reference correction
and a native parameter/module correction share one budget: at most two provider
attempts per variant, never two stacked corrections. Successful variants stay saved.
Both paid attempts remain in the existing cost ledger and archived traces.

The UI now distinguishes invalid provider references from absent local resources.
No matching by approximate model name, string distance, filename guess or first
available capture occurs. This version does not automatically replace or resend the
already saved Interstate Love Song rig on the HeadRush.

## Verification and limits

Offline coverage reproduces the exact 83db/83bd typo and checks alias collisions,
inventory changes, HeadRush/GP-150 eligibility, considered choices, alternatives,
reference/TONE3000 compatibility, lossless native settings, malicious patches,
shared retry bounds, unchanged musical source and complete per-action accounting.
Electron smoke responses exercise short aliases, structured settings and one targeted
repair, native compilation, canonical persistence, reload and error accounting.

No real provider call, audio evaluation or device write is needed for those tests.
Actual model adherence, latency and billed savings require observation after release.
The schema is identical between internal/NAM variants for the same target inventory;
an inventory change can still change the provider prefix. No additional cache-hit
or saving percentage is promised.

Validation on Windows, 25 October 2026:

- 461 TypeScript tests passed, 2 skipped, 0 failed. Skips are the existing absent
  private PRST corpus and OS file-symlink privilege cases.
- Type checking, seven-language translation checks and 13 release-payload tests pass.
- Isolated native worker verification passed without hardware requests.
- Electron smoke passed: HeadRush's intentionally invalid NAM alias received one
  reference-only correction; GP-150 used short aliases directly. Both variants
  compiled, saved canonical IDs and preserved source/parameters through reload.
- All attempts remain accounted for; synthetic HTTP 503 stays unknown with no retry.
  The repair prompt was 2,160 UTF-8 bytes versus 174,826 for the initial HeadRush
  prompt. These are prompt bytes from fixtures, not measured provider tokens or cost.
- Evidence: `artifacts/tests-0.4.26.log`,
  `artifacts/native-isolation-99f6c9d1-c95a-4710-b226-2e8f892b3623/proof.json`,
  `artifacts/adaptation-actions-ui-bd407d00-14d3-4875-a01c-3c2d0bae7b2c/`.
