# TONE3000: authenticated API and public HTML access

User request, 26 October 2026: expose TONE3000 authentication in settings and
investigate data access with and without a token. This extends the existing
resource catalogue contract in `resources-0.3.5.md`. Resource acquisition never
establishes installation on a device, compatibility with its firmware, or sound quality.

## Verified access paths

The [official API documentation](https://www.tone3000.com/api) describes OAuth,
`GET /api/v1/tones/{id}`, and `GET /api/v1/models?tone_id={id}`. File URLs come from
the model's `model_url`. API requests and model downloads use a user Bearer token.
For NAM A2, `architecture=2` is required: the legacy default excludes A2. Paginated
lists must be traversed. Whole-tone ZIP downloads remain a partner-only endpoint.
The integration uses individual models and does not use that ZIP endpoint.

The public tone page is an independent source. On the two public pages tested,
OpenGraph/JSON-LD supplies catalogue metadata and the Next Flight hydration stream
contains the exact public tone's model list, including public storage URLs.
This is an observed implementation detail, not a documented API contract.
Public HTML may change or omit models; then only available metadata is retained.
No endpoint, path or model identifier is guessed, and no login restriction is bypassed.

| Observation on 26 October 2026 | Result |
| --- | --- |
| Anonymous `GET /api/v1/tones/90311` | HTTP 401, missing/invalid Authorization |
| Anonymous `GET /api/v1/models?tone_id=90311&architecture=2` | HTTP 401 |
| [Soldano tone 90311](https://www.tone3000.com/tones/soldano-slo100-90311) | HTML 200; model 759344, public NAM URL observed |
| Anonymous GET of that observed NAM URL | 297278 bytes; JSON `SlimmableContainer`, version `0.7.0` |
| NAM SHA-256 | `49500f6c3448b215feef27bd3612a4d18e89d29b2a6483290adddf5f8f69c6b0` |
| [Mesa IR tone 1612](https://www.tone3000.com/tones/mesa-os-4x12-ir-1612) | HTML 200; model 81565, public WAV URL observed |
| Anonymous GET of that observed WAV URL | 36268 bytes; RIFF/WAVE container |
| WAV SHA-256 | `50656f74a3f67aed28ff01912d0eb8bb66f3b8b769f7b56f6fbce04dd2096182` |

Both real files were fetched into memory by `downloadToneModel` and structurally
inspected; they were not saved into a personal library or committed. The public
pages state a T3K licence; downloading is separate from permission to redistribute.
Initial authenticated-access checks used controlled responses. Subsequent
user-authorized live checks below qualify the actual OAuth session and API calls.

The user's publishable client identifier was stored only in the application's
local connection file, outside Git. The real Device Authorization endpoint
accepted that identifier and issued a user code. Its live validation rejects
`locale`, so the implemented request sends only `client_id` and `scope=read`.
The subsequent user-authorized sign-in succeeded. Live OAuth returned a 12-character
opaque refresh token; the earlier artificial 16-character minimum was removed and
covered by regression tests. Credentials were retained in the real RigStudio OS
encryption context and successfully reopened by a fresh Electron process. No token
or publishable client identifier is committed in this repository.

The isolated Electron settings smoke exercises public identifier save, a fake
OAuth token encrypted with OS storage, clearing the password field, disconnect,
and guards rejecting network/browser actions. It never opens the personal library.

## Application contract

`inspectToneAccess(url, options)` returns resource metadata, access source, safe
model choices, observed API status when attempted, and download availability.
An explicit `accessToken` provider overrides the historical plaintext token file,
including when it returns no token. Thus disconnecting in settings cannot silently
restore an old token. Legacy file lookup remains only for callers without a provider.

API access is attempted first when a user token exists. An unavailable API or denied
model list falls back to public HTML without an Authorization header. If valid API
metadata was retrieved and public HTML is unavailable, metadata remains usable and
no downloadable models are invented. A successful listing is bounded to ten pages
and 900 unique models. A partial listing never masquerades as complete.

`downloadToneModel(url, modelId, options)` re-inspects the tone and resolves the ID
in the main process. It accepts no renderer-supplied file URL. Public files are
limited to HTTPS `api.tone3000.com/storage/v1/object/public/models/` with a plain
NAM/WAV basename. Authenticated URLs additionally allow the exact TONE3000 API
model file/download route, including the observed `/models/<id>/download/<file>.nam`
or `.wav` form with matching model identity. The API returns a 302 to its public
model storage. Exactly one such handoff is accepted when the filename is unchanged;
the follow-up request carries no token and refuses further redirects. Other
redirects are refused; no token goes to another host.
Responses stream within 64 MiB and a 30-second per-request deadline. Basic NAM JSON
or RIFF/WAVE structure is checked before the vault performs its own import checks.
Remote/network diagnostics and reflected credential material never reach IPC.

HTML hydration processing decodes JSON string data and bounded references only;
it never executes page scripts. Models must belong to the requested public,
non-deleted tone. File URLs from unrelated/private records are ignored.

Tests cover public/private identity, Flight references and compact records,
untrusted URLs, token-free fallback, A2 and IR filters, pagination, retained API
metadata after model denial, credential reflection, download re-resolution,
oversized/invalid files, redirects and sanitized transport errors.

## Keyword search, verified 2026-10-26

The shipped `searchTone3000` module was exercised against the live API with the
user-authorized OAuth session, including fresh-process credential recovery:

| Query | Format | HTTP | API total | First result |
| --- | --- | --- | --- | --- |
| Marshall JCM800 | NAM A2 | 200 | 611 | Marshall - JCM800 (Kerry King Signature) [18dBu] |
| Fender Twin clean | NAM A2 | 200 | 104 | Fender Twin Reverb '67 (clean captures) |
| Celestion V30 SM57 | IR | 200 | 74 | Celestion Vintage 30 - 2002 Mesa Boogie 4x12 - SM57 |

The module requests `GET /api/v1/tones/search` with `query`, `page`, `page_size=10`,
`sort=best-match`, `format`, and `architecture=2` for NAM only. Each user search/page
action issues one request; the application limits navigation to five pages.
401, 403 and 429 remain explicit failures. Anonymous API search returned 401.
The public `/search?q=...` HTML is a client shell; the browser renders results
after JavaScript, so fetching that HTML alone cannot provide the search list.

Search results are candidates. For example, the Fender Twin query also returned
a Deluxe Reverb among its first results: keyword relevance does not prove exact
equipment identity or sound suitability. The user chooses tone and model before
download; device installation and audio qualification remain separate.

The official API documentation recommends OAuth Select for browser-based catalogue
selection and describes stronger limits/production access conditions for direct
search. Evaluation succeeded for this account; it does not establish unrestricted
access for every integration. Sources: https://www.tone3000.com/api and
https://www.tone3000.com/api/terms.

## NAM3000 graphical catalogue and complete local exports

The NAM3000 button opens a dedicated responsive catalogue with original upstream
images, creator, description, model count and explicit capture type. Filters select
NAM A2 or IR and amp, amp+cab or cabinet; sorts are relevance, popularity,
trending, newest or oldest. An amp+cab is a single capture including the cabinet,
not a request to add an external IR. Exact API roles map to the local role while
existing user classifications and installation declarations remain preserved.

A complete live run used `Marshall JCM800`, `gear=amp-cab`, and
`sort=downloads-all-time`, returning 285 candidates. The selected tone was
87735, `Marshall Jcm800 + V30 1960`, by `flaviospanker`, licence `t3k`.
Model 741409 was retained and exported as `Jcm800.nam` (295867 bytes,
SHA-256 `3787fff1312938f9d91253ef8180e0ec814b2d442a17f40c8b61ae676bdadd23`).
Its original JPEG image was retained (53807 bytes,
SHA-256 `bf9c1da8b97986b019b5986a461f8e2d7d4184123361944e4f0e40b6f3dcc823`).
The isolated export folder contained exactly `Jcm800.nam`, `metadata.json` and
`image.jpg`. The JSON records source, creator, licence, description, public tags,
makes, dates and counters, and file/image hashes. No personal library was used.

Metadata and original raster images are stored separately by SHA-256. Image
download uses no Authorization header, a strict public-image URL allowlist and
an 8-MiB limit. Failed/absent images are reported separately from a successful
model download. Export creates a new directory, verifies local bytes and preserves
existing files. An isolated Electron fixture also exercises search, selection,
download and full export through the real IPC and local vaults.
