# Contributing

Thanks for your interest! The project is early, so please open an issue before starting large changes.

## Ground rules

- **Offline-first.** Core features (map, location, following, editing, recording) must work in airplane mode. Never require a network call at launch.
- **Battery matters.** No polling, no work while backgrounded unless recording or following, no unnecessary GPS.
- **No GPL-family dependencies** (GPL, LGPL, AGPL) in shipped code, because they conflict with App Store distribution. `npm run license-check` enforces this in CI.
- **Pure logic stays pure.** Code in `src/core` and `src/formats` must not import React Native, so it can be tested in plain Jest.
- **Tests.** New parsing, geometry, or navigation logic needs unit tests. Add real-world sample files to `src/formats/__tests__/fixtures/` (strip personal data first).

## Licensing of contributions

This project is licensed under the [MPL-2.0](LICENSE). By submitting a contribution you agree it is licensed under the MPL-2.0. Please add the standard MPL header to new source files:

```
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
```

## Checks

```bash
npm run typecheck && npm test && npm run license-check
```
