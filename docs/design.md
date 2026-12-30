# sleep-inbox: design note

sleep-inbox is a small web app for working through the provisional (T1)
candidates that [Sleep](https://github.com/aydinnyunus/sleep) (`pi-sleep-agent`)
distils from agent sessions. Sleep's own review surface is a command line. With
a few thousand candidates per host that is too slow, so this app shows them as
an inbox and takes one of four votes on each: promote, keep, discard, reject.

It has two parts, laid out as the agent inbox is: `gateway/`, a Python service
that reads and changes one host's Sleep home, and `web/`, a TypeScript and
Preact page that the service serves.

## 1. What Sleep holds

Sleep keeps three tiers under `$SLEEP_HOME` (default `~/.sleep`):

| Tier | Where | What |
|---|---|---|
| T0 | `buffer/` | raw session captures; not shown here |
| T1 | `candidates/<id>.md` | distilled, provisional records: frontmatter and a body |
| T2 | `memory/` | permanent records, written only by an explicit promote |

`archive/candidates/` holds T1 files that left the review pool (promoted ones,
and from this app discarded ones). `.quarantine/` holds text Sleep refused to
make a candidate; the app shows its count and nothing else.
`feedback.sqlite3` is the ledger of how recalled records fared in sessions.

Sleep's verbs on a candidate are `promote`, `demote`, `refuse`, `keep` and
`supersede`. There is no verb that removes a candidate without a verdict.

## 2. The four votes

| Vote | Key | What it does in Sleep | Afterwards |
|---|---|---|---|
| Promote | `p` | `store.promote(id, confirmed=True)`: writes the T2 file and index line, archives the T1 file as `promoted` | permanent; recalled as approved memory |
| Keep | `h` | `store.keep_candidate(id, weeks)`: writes `kept` and `kept_until` | still T1 and still recalled; out of the inbox until the date passes |
| Discard | `d` | under Sleep's candidate lock, writes the record to `archive/candidates/` with `status: discarded`, then removes it from `candidates/` | no verdict; no longer recalled; Sleep may learn it again |
| Reject | `r` | `store.set_status(id, "refused", notes)`, which is what `sleepctl refuse` runs | a verdict; Sleep blocks near-duplicates of a refused record from being proposed again |

Promote passes `confirmed=True` because the vote is John's own, cast after
reading the record. The page asks once before it sends a promote. Sleep still
refuses a speculative record, and its message is shown.

Keep takes a number of weeks, 8 unless the page sends another. Reject takes an
optional note.

Every vote can be taken back:

| From | Action | How |
|---|---|---|
| parked (kept) | `restore` | removes `kept` and `kept_until` |
| discarded | `restore` | sets `status: provisional`; Sleep's own relocation moves the file back to `candidates/`. A record that was parked when it was discarded is parked again |
| rejected | `restore` | sets `status: provisional`, and puts back the note the rejection replaced |
| promoted | `demote` | `store.demote(id)`: Sleep marks the T2 copy retracted, drops its index line, and leaves the candidate refused |
| promoted | `unpromote` | `demote`, then `restore`, which also puts back the record's source as it was before the confirmation |

The page's Undo, after a vote, sends `restore` (or `unpromote` after a promote).
The same actions stand on each record in the Parked, Discarded, Rejected and
Promoted views, so a vote can be taken back on any later day.

A vote names ids, so one request carries one record or a selection of
thousands. The answer says, for each id, whether it was done and why not.

## 3. How the store is changed

The service imports the Sleep package it is pointed at (`sleepkit`, from the
installed, pinned `pi-sleep-agent` tree) and calls its functions. It never
writes a candidate file by other means.

- Promote, keep, reject and demote are Sleep's own functions, unchanged.
- Discard and restore have no Sleep verb. They take Sleep's own candidate lock
  (`store._store_lock(".candidate-write.lock")`), read with
  `store.get_candidate`, write with `store._write_candidate` (a temporary file
  and an atomic rename) and move with `store._relocate_for_status`.
- Discard writes the archive copy first and removes the pool copy second. A
  stop between the two leaves the record provisional, as it was, and a second
  discard finishes it.

The lock is the one `record_injection`, `keep` and `set_status` take in every
Sleep process, a nightly run included, so a vote and a concurrent Sleep write
cannot interleave on one file. It is an exclusive `flock`, held for one
record's read and write. All votes of one service run on one worker thread, in
the order they arrived.

T2 is always Sleep's own memory directory (`SLEEP_MEMORY_DIR` if Sleep's
environment names one, else `$SLEEP_HOME/memory`), never a directory derived
from the service's working directory.

Reading takes no lock and writes nothing. The feedback ledger is opened
read-only; the service never reserves one of Sleep's weekly recommendations.

## 4. What the inbox shows

A candidate is in exactly one state:

| State | Rule |
|---|---|
| inbox | in `candidates/`, `status: provisional`, not kept |
| parked | in `candidates/`, `status: provisional`, kept until a later day |
| rejected | `status: refused`, in either directory |
| discarded | in the archive, `status: discarded` |
| promoted | in the archive, `status: promoted` |
| other | anything else (superseded, for one); listed, never voted on |

`provisional` in the status counts is inbox plus parked, which is the number
`sleepctl status` prints as provisional.

For each record the page has: body, kind, project directory, tags, evidence,
source, trust, when it was captured, how often it was recalled (`injected`) and
re-learned (`rediscovered`), its notes, and its **signal**. The signal is
Sleep's own judgement from the feedback ledger (`review.classify`): a label
such as `consider promotion`, `consider refusal` or `investigate`, the session
counts behind it, and whether Sleep reserved it as one of this week's
recommendations. Recommended records sort first, then the other records whose
label asks for a decision, then the rest, newest first. A Sleep build without
the review module gives no signals, and the page shows none.

The page takes one snapshot per host and does the rest itself: filter by host,
project, kind, tag and words; group by project; count. A project is a record's
working directory with a `.worktrees/<name>` tail folded away. The list draws
only the rows in view, so a few thousand records scroll and filter at once.

Keys: `j`/`k` or arrows move; `x` selects, `a` selects all shown, `Esc` clears;
`p`, `h`, `d`, `r` vote on the selection or on the row under the cursor;
`H` keeps for a chosen number of weeks, `R` rejects with a note; `u` undoes;
`/` searches; `?` lists the keys. After a vote the cursor is on the next row.

## 5. The service's interface

All under `/api/v1`. Every request must carry the header `X-Sleep-Inbox: 1`.

| Request | Answer |
|---|---|
| `GET /api/v1/hosts` | this host's name, and the peers it can reach for, by name |
| `GET /api/v1/hosts/{host}/snapshot` | counts, version, and every record with its state and signal; `If-None-Match` gives 304 while nothing changed |
| `POST /api/v1/hosts/{host}/votes` | body `{action, ids, weeks?, note?}`; per-id results, each changed record as it is now, the counts, and the snapshot's tag before and after |
| `GET /healthz` | `{ok, host, version}`; no data |

Everything else is the bundle's files, by an exact list made at start.

## 6. Security model

The records are private and a promote writes permanent memory, so:

- **Loopback only.** The service binds a loopback address and refuses any
  other. Each host publishes it through its own HTTPS reverse proxy, on an
  origin of its own, which admits a short list of source addresses and logs
  nothing of a request.
- **Host check.** A request whose `Host` is not one the service was configured
  with is refused, which closes DNS rebinding.
- **Cross-site requests.** Every API request needs `X-Sleep-Inbox: 1`, a
  header no cross-site form or image can send, and no CORS answer ever allows
  it. A request that carries `Origin` must name a configured origin, and one
  that carries `Sec-Fetch-Site` must say `same-origin`. A vote must also be
  JSON. A request that fails any of these changes nothing and gets 403.
- **No credentials.** There is no token, cookie or password. Who may connect
  is decided by the proxy's source list, as for the host's other dashboards.
- **No private text in logs.** The service has no access log. What it logs is
  its start, its stops, and an error's class; never a path, an id, a query or
  a record's text.
- **The page** is served with a strict Content-Security-Policy (own origin
  only, no inline script), `nosniff`, no framing and no referrer; API answers
  are `no-store`.

A process of the same user on the same host can already read and write the
Sleep home, so the loopback port adds nothing to what it could do.

## 7. The hub

Any service can be given peers: a name and the HTTPS origin of that host's
published service. It then answers `/api/v1/hosts/{peer}/…` by sending the
same request to the peer and passing the answer back, so one page works on
every host. The page asks each host separately: a peer that is down shows as
unreachable and the others are unaffected.

A forwarded request is marked `X-Sleep-Inbox-Hop: 1`. A service never forwards
a request that carries the mark, so two hubs that name each other cannot loop,
and a peer serves a forwarded request only for its own name. The hub sends no
`Origin`; the peer's proxy admits the hub by its address. TLS certificates are
checked against the configured CA bundle.

## 8. Configuration

One TOML file, named on the command line, with no secret in it:

```toml
host = "alpha"                       # this host's name in the page
bind = "127.0.0.1"
port = 7450
sleepkit = "/path/to/pi-sleep-agent" # the directory that holds sleepkit/
web_root = "/path/to/web/dist"
hosts = ["127.0.0.1:7450"]           # Host values accepted
origins = ["https://alpha.example:8450"]
# sleep_home = "/path"               # default: Sleep's own ($SLEEP_HOME or ~/.sleep)
# ca_file = "/path/ca-bundle.crt"    # default: the system's
# keep_weeks = 8

[peers]
beta = "https://beta.example:8450"
```

## 9. Tests

- `gateway/tests` (pytest): every vote and its reversal on a Sleep home made
  for the test, bulk votes, a vote against a held Sleep lock and against
  concurrent Sleep writers, the state and count rules, the signals, every
  refusal of section 6, and three services as a hub with one peer down.
- `web/test` (Vitest): the page's logic, which is plain TypeScript without the
  DOM: filtering, grouping, sorting, selection, the key map, the window of
  rows, optimistic votes and undo.
- `web/e2e` (Playwright): the built page against a real service over a
  generated Sleep home of 2,600 records.

No test reads or writes a real Sleep home, and no fixture holds real text.
