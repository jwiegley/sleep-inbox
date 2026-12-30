# sleep-inbox

A small web app for working through the provisional memory that
[Sleep](https://github.com/aydinnyunus/sleep) (`pi-sleep-agent`) distils from
agent sessions. Sleep's own review surface is a command line; with thousands of
candidates that is too slow. sleep-inbox shows them as an inbox and takes one of
four votes on each record, or on a selection of any size:

| Vote | Key | Effect |
|---|---|---|
| Promote | `p` | Sleep's `promote`, confirmed by you: permanent memory (T2). Asks first. |
| Keep | `h` | Sleep's `keep`: stays provisional and recalled, out of the inbox for 8 weeks (`H` asks how many). |
| Discard | `d` | Moved to Sleep's candidate archive with no verdict. No longer recalled; may be learned again. |
| Reject | `r` | Sleep's `refuse`: marked wrong (`R` adds a note). Sleep will not propose it again. |

Every vote can be undone (`u`), and taken back later from the Parked,
Discarded, Rejected and Promoted views. One instance can be a hub that shows
and votes on several hosts' records in one page.

`docs/design.md` says how it works and what it promises: how the Sleep home is
changed, the security model, and the hub.

## Parts

- `gateway/`: the Python service (aiohttp). It reads and changes one host's
  Sleep home through Sleep's own code, serves the page, and forwards to peers.
- `web/`: the page (TypeScript, Preact, Vite), in the look of the agent inbox.

## Develop

The flake's shell has everything: Python with aiohttp and pytest, Node, the
Playwright browsers, and Sleep's release tree for the tests to run against.

```sh
direnv allow                      # or: nix develop
cd gateway && python -m pytest    # the service
cd web && npm install --ignore-scripts
npm test                          # the page's logic (Vitest)
npm run e2e                       # the built page against real gateways (Playwright)
npm run build                     # type checks, then web/dist
```

No test touches a real Sleep home. Each makes its own from generated text.

## Run

Write a configuration file (`docs/design.md`, section 8) and start the service:

```sh
gateway/bin/sleep-inbox serve --config gateway.toml
gateway/bin/sleep-inbox counts --config gateway.toml   # read-only: the host's counts as JSON
```

It binds a loopback address only. To reach it from another machine, put an
HTTPS reverse proxy with a source allowlist in front of it, on an origin of its
own, and name that origin in `origins`. There is no login: who may connect is
the proxy's decision.

## Licence

BSD 3-Clause; see `LICENSE`. The bundled font is IBM Plex Sans under the SIL
Open Font License (`web/fonts/LICENSE.txt`).
