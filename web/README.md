# sleep-inbox, the page

TypeScript and Preact, built by Vite into `dist/`. The gateway serves the built
files itself; there is no development server.

- `src/core/` is the page's logic, with no DOM: `model.ts` (what the list
  shows), `window.ts` (which lines are drawn), `keys.ts` (the key map) and
  `store.ts` (state, votes, undo). `tsconfig.core.json` checks it against a
  library without the DOM, and `test/` proves it with Vitest against a fake
  gateway.
- `src/ui/` draws the store. `src/styles/tokens.css` and the font are the agent
  inbox's own.
- `e2e/` runs the built page in nixpkgs' Chromium and WebKit against three real
  gateways over generated Sleep homes (2,600, 240 and 60 records), one of them a
  hub with a peer that is down.

```sh
npm install --ignore-scripts
npm test
npm run e2e        # inside the flake's shell
npm run build
```

`@playwright/test` is pinned to the version of nixpkgs' `playwright-driver`,
whose browsers the tests use; `scripts/e2e.sh` refuses to run when they differ.

The lockfile was resolved with npm 11 (`npm install --ignore-scripts
--package-lock-only`): npm 10.9.9 cannot resolve this set from `package.json`
alone, though it installs from the lockfile.
