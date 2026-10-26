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
Authenticated access is tested through controlled responses. No real OAuth
session or valid user token was available for live authenticated qualification.

The user's publishable client identifier was stored only in the application's
local connection file, outside Git. The real Device Authorization endpoint
accepted that identifier and issued a user code. Its live validation rejects
`locale`, so the implemented request sends only `client_id` and `scope=read`.
No user sign-in or authenticated file download was completed by this check.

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
model file/download route. Redirects are refused; no token goes to another host.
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
