# GP-150 empty design correction — 0.3.3

The reported UKPUNK draft contained five disabled `None` records. Such records
describe empty slots, not distortion, amplifier, gate, cabinet or reverb models.
The application previously offered them to generation and accepted an entirely
bypassed design. A native draft also masked its immutable source models during
subsequent adaptation. The user's local bank contains 200 validated PRST sources;
absence of donor files is not the observed explanation.

Generation now derives its model catalogue and permitted parameter defaults from
the actual source/donor records, following the composer's donor order. Empty or
ambiguous records cannot be selected as sound models. Neither generation nor
native export accepts a chain without an active sound model. Volume alone does
not qualify. Source inspection still preserves empty records and opaque bytes.

UI distinguishes usable donor models from empty slots, keeps adaptation accessible
for a broken native draft, and explains why an empty design cannot be exported.
No library document or existing source file is rewritten automatically.

## Offline correction artifact

`release/0.3.3/UKPUNK.prst` and `UKPUNK.rig.json` are an independently prepared
musical approximation using the local source at zero-based slot 105 and verified
donor records: Gate 1, Green OD, UK 800, UK Vintage 4x12 and Room. All five models
are enabled. Export/decode confirms every requested setting. The separate Python
laboratory parser confirms the 1128-byte profile, structure and CRC.

Evidence scripts/reports remain under ignored `artifacts/prepare-ukpunk.ts` and
`artifacts/ukpunk-independent-validation.json`. No hardware write, Valeton Suite
import or listening qualification is claimed. The existing unsaved user draft is
not available in the SQLite library; the delivered artifact does not pretend to
recover settings that were never stored.

Validation: 97 application tests pass, including mocked AI with an empty source
and 200 valid synthetic donor records, rejection of None/disabled/volume-only
responses, native export and UI selection regressions. TypeScript and production
build pass; the bundled HeadRush executable passes its offline isolation check.
