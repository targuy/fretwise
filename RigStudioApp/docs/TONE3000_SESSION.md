# TONE3000 account session

NAM3000 and Settings show the API-verified account, not merely the presence of a
stored token. The normal account screen never asks again for an application key
that is already configured. **Actualiser la connexion** checks the existing
session; it does not start another browser authorization.

The previous UI displayed an expired access-token date as a need to reconnect,
even when a usable refresh token existed. It also offered a new Connect flow to
an already configured account. The public-key editor and manual OAuth input were
easy to confuse. Version 0.4.32 separates these facts and checks the actual API.

## State and renewal

- `checking`: account verification in progress; no new authorization offered.
- `connected`: successful `GET /api/v1/user`, with sanitized account display and
  verification date. Verified state is cached for at most 60 seconds.
- `offline`: verification or refresh unavailable; saved credentials are retained.
- `disconnected`: no stored user credentials; initial authorization can be started.
- `reauth-required`: expired credentials without refresh, or an explicit refusal;
  the user may authorize again using the retained application identifier.
- `storage-error`: local encrypted credentials cannot be read; never show connected.

The main process verifies on startup, before catalogue search, when Settings or
NAM3000 is opened/focused, and once per minute while the application is running.
Since 0.4.33, main also checks immediately on window focus and system resume.
Settings and NAM3000 refresh their visible state on the browser's online event.
Authenticated tone details, model listings and file reads also recover one 401
with a shared single refresh/retry budget per operation. Public pages and storage
files never trigger refresh or receive account credentials. Local persistence is
not replayed during this recovery.
Access tokens approaching expiry are renewed from the encrypted refresh token.
Concurrent checks and refreshes share a request. An explicit 401 can trigger one
refresh and one read-only search retry. 403 and 429 do not cause repeated logins.
Transient network/server failures never delete the saved session. A revoked
refresh grant (`invalid_grant`) requires a new user authorization.

The [official API](https://www.tone3000.com/api) identifies the application using
its public key; that key is not user authentication. User identity is verified by
`GET /user`. OAuth device codes are acquired only after an explicit connection
action and account verification determines that another authorization is needed.
Neither access nor refresh tokens enter renderer state, logs or Git.

## Validation

Automated tests exercise expired-token renewal after restart, concurrent refresh,
verification cache and 401 recovery, revoked grants, offline preservation, stale
responses after disconnect, credential-type mistakes, and unchanged search input.
The complete suite passes 598 tests with two intentional skips (0.4.33).

An isolated Electron test checks all seven locales, verified account display,
absence of a repeated Connect button/public-key editor, rejection of a pasted
public key without disconnecting, explicit verification without a device grant,
and the visible connected banner in NAM3000. Hardware transfers and unsaved rig
draft preservation remain covered by the same smoke.

The actual saved Windows session was decrypted only in the application's secure
storage context. The new verifier obtained `connected` with an actual account;
keyword search returned HTTP 200 without any new login or key entry. Ignored
local proof: `artifacts/tone3000-session-diagnostic.json`. Fixture screenshots
show isolated UI tests and must not be presented as live account evidence.
