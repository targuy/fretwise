# RigStudio 0.3.6 — Settings and localization

Product request: centralize AI and owned-device configuration, with a persistent language
setting and a flag selector at the top of every page. Scope: standalone desktop application.

## Delivered behavior

- Settings combines language, owned devices, AI provider/models/web search, credential
  management and the HeadRush connection. Inventory remains on the device page.
- Supported locales: French, English, Simplified Chinese, Japanese, Spanish, Portuguese
  (Portugal), German. SVG flags render consistently on Windows; the menu supports keyboard
  arrows, Home/End and Escape, with native-language labels.
- Changing language saves immediately. Other unsaved settings and the current rig survive
  navigation and language changes. Unselecting a device does not delete existing work.
- Application UI, reference descriptions, native parameter labels, PDF labels and known
  application messages are localized. New AI requests ask for descriptive output in the
  selected language, preserving protocol identifiers. Existing user text is not rewritten.
- Provider preferences are local to RigStudio. Legacy credentials remain reusable in main;
  no credential value is returned by bootstrap. New keys require OS-encrypted storage.
  Removing a key disables automatic fallback; reusing an existing configuration is explicit.

## Reproducible validation

Run from `RigStudioApp`, with Pixi:

```powershell
pixi run test
pixi run check-translations
pixi run test-settings-ui
pixi run package
```

The Windows Electron smoke uses a new `artifacts/settings-ui-<uuid>` data directory and a
blocked HeadRush transport. It makes no paid AI request and performs no hardware write.
It checks all seven languages across five views, draft preservation, empty credential
inputs, saved ownership/preferences and restoration after renderer reload. Screenshots
and JSON evidence are written under ignored `artifacts/`; personal data is not touched.

Unit coverage includes revision conflicts, invalid settings, encrypted-key persistence,
disabled fallback, language-specific mocked requests to both AI providers, dictionary
coverage/interpolation, native descriptions, PDF localization and draft rebasing.
Unknown third-party diagnostics remain verbatim. Audio/hardware behavior and paid provider
responses are outside this release's validation scope.

## Release evidence

Validated on Windows, 2026-10-23:

- Application tests: 158 passed, 0 failed, 1 skipped (Windows symlink privilege).
- Native HeadRush tests: 31 passed.
- Translation audit: 686 extracted sources, 830 dictionary entries per language;
  no missing required entry or altered interpolation placeholder across seven languages.
- Actual Electron smoke: seven languages across five views, all assertions passed.
  English, Chinese and Japanese screenshots inspected for layout and text rendering.
- TypeScript and production build succeeded. Build reports a non-blocking bundle size
  advisory because the seven dictionaries are included locally for offline use.
- NSIS installer: `release/0.3.6/RigStudio Setup 0.3.6.exe`, 131686576 bytes.
- SHA-256: `3cfb2ce622a4370c38853c5c017a34f6eaff8c7257b404381f3410aaf86b5ae9`.
- Packaged ASAR reports 0.3.6. All 79 native manifest files verified by SHA-256;
  packaged GP-150 reference loader validates 200 presets and 40 inventory entries.

Distribution is an installer; an existing open personal session is not closed or upgraded
automatically, preserving unsaved work. No installation over the user's current session
was performed during validation.
