# Ariadne

A campaign layer for omp. A director works a campaign's coverage keys and Intent
frontier through task workers, backed by an append-only ledger and an
evidence-based `seal`. Ariadne is additive: it adds campaign tools and director
guidance without changing omp's built-in tools or runtime.

## Requirements

- omp
- Bun (development)

## Install

```sh
omp plugin install github:x15rte/Ariadne
```

## Run from source

```sh
omp -e src/ariadne.ts
```

Start a campaign from the composer:

```text
/ariadne <goal>
```

The chair talks to the director in the normal composer. The director fixes the
contract, turns observed items into Intents, opens one Branch per Intent,
dispatches `task` workers, records each result once, verifies path evidence, and
seals only when the coverage keys, the Intent frontier, and the observations are
settled.

## Commands

- `/ariadne [<goal>]` — enter Ariadne, optionally sending a goal.
- `/ariadne help` — print the chair reference: subcommands, Autonomy
  values, Director tools, configuration keys, and artifact locations; works
  while Ariadne is off.
- `/ariadne board [overlay]` — coverage, Intent frontier, branch states,
  observed items, and blockers; `overlay` opens the read-only TUI view.
- `/ariadne retro` — attempts by key with angle, model/tier, evidence, review,
  and terminal reason.
- `/ariadne export board|retro|seal` — write Markdown and JSON under the
  campaign's `exports` directory; `seal` needs an existing seal receipt.
- `/ariadne hint <text>` — append durable guidance carried into later briefs.
- `/ariadne tell <branch> <text>` — steer a live worker with a recorded steer.
- `/ariadne stop` — cancel every live Branch atomically.
- `/ariadne done [note]` — run `seal` and post the report; the optional note is
  the chair's narrative.
- `/ariadne new [--template <name>]` — start a new session and campaign,
  optionally from `.omp/ariadne/templates/<name>.json`.
- `/ariadne autonomy <chair|autopilot|observer> [directive]` — set the
  confirmation posture; `autopilot` (the default) sets the contract and journals
  the skipped confirmation, while `chair` is the manual posture that confirms.
- `/ariadne override <action>` — arm a one-shot chair override for the policy
  guard.
- `/ariadne off` — leave Ariadne; workers stay alive.

## Campaign tools

Director tools: `contract`, `add_intents`, `open_attempt`, `open_branch`,
`open_wave`, `report`, `verify`, `attach`, `adopt`, `cancel`, `correct`,
`resume`, `hint`, `board`, `retro`, `seal`. Workers also have `suggest`.

- `contract` fixes one falsifiable goal, coverage keys, constraints, and an
  optional budget. Additive revisions run beside live work; destructive
  revisions need no live Branch.
- `add_intents` promotes observed items into Intents in one batch, retires
  Intents or observations with a reason, declares a validated waiting Intent
  with a reason and revisit condition, and decides worker suggestions.
- `open_attempt` claims one Intent and opens its Branch in one call.
  `open_branch` and `open_wave` create their Intents. Each Intent has at most
  one live Branch; distinct angles may share a coverage key up to
  `maxParallelPerKey`.
- `report` records an Attempt; a `progress` outcome is a Checkpoint that holds
  the claim. `verify` hashes the covering Attempt's path evidence.
- `attach` rebinds a revived idle or parked agent; `adopt` binds an untracked
  agent. `cancel` kills the worker, records a canceled Attempt, releases the
  claim, and resolves the Intent in one transition. `correct` redirects a live
  Branch inside its brief. `resume` closes an interrupted Branch and opens a new
  one from its Checkpoint.
- `hint` carries durable chair guidance into later briefs. `board` and `retro`
  are read-only projections. `seal` runs the Seal.
- `suggest` is advisory: a worker proposes an Intent suggestion, and the director
  promotes, marks duplicate, or ignores it. It never writes an Intent, Branch,
  or Attempt.

## Convergence

- The first verified cover wins its coverage key. Live siblings continue to
  their next Checkpoint, record a `crosscheck` of `agree`, `conflict`, or
  `unknown`, and stop cooperatively.
- A conflicting crosscheck is a warning and a chair decision; it does not
  reopen a verified cover automatically.
- A required key with no verified cover and no open or claimed Intent triggers a
  recovery round: the director opens a new Intent with a new angle or evidence,
  declares a validated waiting Intent, or retires the key. Three unchanged
  recovery rounds back off and record `CHAIR_ATTENTION`.
- The patrol wakes the director in the main session with a code-computed
  digest. It never kills a worker on time.
- `seal` requires every required key to be verified or retired, every Intent to
  be resolved or retired, every observed item to be promoted or retired, and
  every live Branch to be terminal. The verdict is `proven`,
  `closed_with_gaps`, or `incomplete`.

## Budgets, checkpoints, and evidence

- Budget caps are opt-in and unset by default. They gate new work only: a
  terminal outcome is always recorded, and a running worker is never killed by
  a budget or timeout. `BUDGET_OVERRUN` is visible on the board and in seal.
- `maxParallelPerKey` defaults to 2; 0 means no per-key cap.
- Checkpoints record stage, evidence, and usage, hold the claim, and can be
  resumed from without replaying an old transcript. `open_attempt` and
  `open_branch` accept advisory `effortMs` and `checkpointEveryMs` windows that
  appear in the brief; neither window stops the worker.
- Evidence accepts `path:` files, directories, `manifest:` files, and `cmd:`
  assertions with expected and observed exit code, stdout, and stderr. `verify`
  never executes a command; a command assertion is checked against the
  recorded observation. A covered claim needs a hashed path or manifest.
- Director inspection is read-only. `bash` and write/exec tools stay blocked;
  add a read-only MCP tool through `readOnlyTools` to expose it directly.

## Configuration

Set `ARIADNE_CONFIG` to a JSON object to override defaults:

```sh
ARIADNE_CONFIG='{"maxParallelPerKey":3,"patrolIntervalMs":300000,"staleAfterMs":900000}' \
  omp -e src/ariadne.ts
```

The same keys are exposed on the plugin settings page under
`/settings` → Extensions. Ariadne reads them once at session start, so a
change applies to the next session; it never rewrites the Autonomy recorded by
a live Campaign. Plugin settings sit below `ARIADNE_CONFIG`, which still wins
for one process.

Supported fields include:

- `autonomy` (default `autopilot`; `chair` is the manual posture),
  `defaultTier` (`unset`, `fast`, or `good`), `artifactRoot`, `readOnlyTools`
  (comma-separated, empty for no allowlist), `isolationPreset` (empty for none)
- `maxParallelPerKey` (default 2, 0 means no per-key cap), `patrolIntervalMs`
  (default 600000, 0 disables, values below 60000 fall back to the default),
  `crosscheckWindowMs`
- `maxBranches`, `maxAttemptsPerKey`, `maxWallClockMs`, `minAttempts`
- `staleAfterMs`, `autoReclaim`, `maxCandidateIntents`, `boardCompactTokens`,
  `retroRecentAttempts`, `briefMaxTokens`
- `evidenceMaxBytes`, `evidenceTtlMs`, `rehashEvidence`
- `sealReport`, `boardSnapshot`, `compactionDigest`, `lessons`

## Artifacts

The append-only ledger lives in the omp session branch. Files are written under
`.omp/ariadne/`:

- `<campaign-id>/report-<timestamp>.md` — one report per seal.
- `<campaign-id>/exports/{board,retro,seal}.md` and `.json` — explicit exports.
- `<campaign-id>/board.md` — board snapshot when `boardSnapshot` is enabled.
- `templates/<name>.json` — reusable contract templates.
- `lessons.md` — sealed-campaign lessons when `lessons` is enabled.

## Verify

```sh
bun test
bun run typecheck
```
