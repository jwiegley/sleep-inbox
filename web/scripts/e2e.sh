#!/bin/sh
# Playwright with nixpkgs' browsers, which the development shell names. Arguments go to Playwright.
set -eu
cd "$(dirname "$0")/.."
: "${PLAYWRIGHT_BROWSERS_PATH:?run inside the development shell (direnv, or nix develop)}"
: "${SLEEP_INBOX_SLEEPKIT:?run inside the development shell}"
installed=$(node -p 'require("./node_modules/@playwright/test/package.json").version')
if [ "$installed" != "${SLEEP_INBOX_PLAYWRIGHT_DRIVER:-}" ]; then
  echo "e2e: @playwright/test $installed, nixpkgs' playwright-driver ${SLEEP_INBOX_PLAYWRIGHT_DRIVER:-unknown}: they must be one version" >&2
  exit 3
fi
env -u TMUX npm run build
exec env -u TMUX node node_modules/@playwright/test/cli.js test "$@"
