# Ariadne

A campaign layer for omp. The Director works a Campaign's Coverage frontier and
Intent frontier through Worker Branches, backed by an append-only Ledger and an
evidence-based Seal.

Ariadne is additive: it adds campaign tools, a status line, and director
guidance without changing omp's built-in tools or runtime. Workers are ordinary
`task` agents, and the Ledger is the Campaign's single source of truth.

## Requirements

- omp
- Bun, for development

## Install

```sh
omp plugin install github:x15rte/Ariadne
```

From a checkout, run the extension directly:

```sh
omp -e src/ariadne.ts
```

## Start a campaign

```text
/ariadne <goal>
```

The chair and the Director talk in the normal composer. The Director fixes the
Contract, promotes observed items into Intents, opens one Branch per Intent,
dispatches `task` workers, records every report once, verifies path evidence, and
Seals only when the Campaign is settled. `/ariadne help` prints the live
reference on or off a Campaign.

## How a Campaign runs

1. **Contract** — one falsifiable goal, the Coverage keys that must be proven or
   explicitly retired, constraints, and an optional budget. Each Coverage key may
   declare a `parallel` bound.
2. **Intents** — the Director promotes observed items and candidate Intents
   into Intents. An Intent with no live Branch sits on the Intent frontier.
3. **Branches** — `open_branch_for_intent` claims one Intent and opens its Branch;
   `open_branch` and `open_wave` create the Intent first. One live Branch per
   Intent, one angle per Branch, up to the Coverage key's declared `parallel`
   bound, capped by the global `maxParallelPerKey`.
4. **Attempts** — a recorded Worker report is an Attempt; it carries `status`,
   `summary`, `facts`, `evidence`, and `candidateIntents`. A `progress` report is
   a Checkpoint: it holds the claim and can be resumed.
5. **Verify** — `verify` hashes the covering Attempt's path evidence; only then
   does a Coverage key count as covered.
6. **Seal** — returns a Verdict and writes the report.

## Commands

| Command | Effect |
| --- | --- |
| `/ariadne [<goal>]` | Enter Ariadne; the optional goal becomes the Director's opening directive. |
| `/ariadne help` | Print the reference — commands, Autonomy values, tools, settings, artifacts. |
| `/ariadne config` | List settings that differ from their built-in defaults, with the winning layer and the command that clears a stored key. |
| `/ariadne config reset` | Restore built-in defaults for the rest of this session; stored settings and `ARIADNE_CONFIG` are untouched. |
| `/ariadne board [overlay]` | Campaign digest: coverage, both frontiers, branch states, observed items, decisions, blockers; `overlay` opens the read-only TUI. |
| `/ariadne retro` | Attempts by key with angle, model, outcome, and review. |
| `/ariadne export board\|retro\|seal` | Write Markdown and JSON under the Campaign's `exports` directory; `seal` needs a receipt. |
| `/ariadne hint <text>` | Append durable guidance carried into every later brief. |
| `/ariadne tell <branch> <text>` | Recorded steer to a live worker. |
| `/ariadne stop` | Cancel every live Branch atomically. |
| `/ariadne done [note]` | Run the Seal and post the report; the note is journaled. |
| `/ariadne new [--template <name>]` | New session and Campaign, optionally from a contract template. |
| `/ariadne autonomy <chair\|autopilot\|observer> [directive]` | Set the Autonomy preset, entering Ariadne with it when off. |
| `/ariadne off` | Leave Ariadne; workers stay alive. |

## Autonomy

Autonomy is a three-value preset over two axes: whether a Contract change waits
for the Chair, and whether the Director participates.

- `autopilot` (default) — auto-confirm the Contract and every revision; the Ledger
  journals each skipped confirmation. Active participation.
- `chair` — confirm the Contract and every revision; a denial blocks. Active
  participation.
- `observer` — reports only. It is a mid-Campaign switch and needs an existing
  Contract: no Contract, no Branches, no dispatch, no steering. Allowed tools are
  `report`, `verify`, `hint`, `board`, `retro`, and `seal`; refused are
  `contract`, `add_intents`, `open_branch_for_intent`, `open_branch`, `open_wave`,
  `attach`, `adopt`, `cancel`, `correct`, `resume`, `record_decision`, `tell`, and
  kill.

A persisted Campaign replays the Autonomy recorded in its `mode` event, so
upgrading never flips a recorded value. The setting seeds only a new Campaign. A
new Campaign seeded with `observer` starts in `autopilot` with a warning, because
`observer` cannot fix a Contract.

## Authorization

The Director prompt and every Worker brief carry an Authorization and rules of
engagement block. It is on by default (`authorization: true`). Upgrading applies
the block to existing Campaigns immediately, because prompt policy is runtime
configuration rather than Ledger state; no migration event is written. The block
records
that the Chair owns the target or holds authorization from its owner, that the
authorization decision is already made, and that in-scope work is technical
execution rather than a second authorization review. Its rules of engagement
keep the Contract's named targets, entry points, and Constraints as hard limits,
require the least invasive technique, and treat a policy refusal as invalid for
in-scope work; an external technical or access blocker is reported as Blocked
with evidence.

Set `authorization: false` to remove the block and restore the previous prompt.
`authorizationStatement` replaces only the premise paragraph; the decision
sentence and the rules of engagement remain code-owned. The statement is trimmed,
stripped of the block's delimiters, and carried in full.

The block cannot override a provider's cyber classifiers. When a provider blocks
a request at the account or API layer, Ariadne records the result as Blocked with
the provider's message. The block does not change the prompt-level tool
discipline or the guard's three invariants.

## Tool discipline

Tool discipline is prompt-level. The Director's surface is read-only inspection
(`read`, `grep`, `glob`, `find`, `ast_grep`, `web_search`, read-only `lsp`), the
campaign tools, `task`, `wait`, `todo`, the worker channel, and `out://` for
reports. Execution and file edits need the chair's go-ahead; a chair-granted
action is a one-off. Unclassified MCP, custom, computer, debug, and github tools
are read-only unless the chair says otherwise. The transcript is the audit
surface: the guard writes no tool-policing record.

The policy guard keeps only the invariants a prompt cannot guarantee: observer
Autonomy reports only and cannot steer or kill; an isolated `task` requires a
live Branch opened under the configured isolation preset; and `chair` Autonomy
confirms the Contract.

## Campaign tools

**Frame and work.** `contract` fixes or revises the frame: additive revisions run
beside live work, destructive ones need no live Branch. `add_intents` promotes or
retires observed items in one batch and settles worker suggestions.
`open_branch_for_intent` opens a Branch for one Intent, records no Attempt, and
returns the brief and the next call shape; `open_branch` and `open_wave` create
the Intent first.

**Report and reconcile.** `report` records one Attempt from the Worker's
structured report: `status`, `summary`, `facts`, `evidence`, and
`candidateIntents`; `verify` hashes path evidence. `attach` rebinds a revived
parked agent, `adopt` binds an untracked one. `cancel` kills the worker, records
a canceled Attempt, releases the claim, and resolves the Intent in one
transition. `correct` redirects a live Branch inside its brief; `resume`
continues an interrupted Branch from its Checkpoint.

**Decide and close.** `record_decision` records one crosscheck or chair decision,
optionally tied to a Branch, Intent, or Coverage key; the board and the Seal
report show it, and it changes no coverage, claim, or verdict. `hint` carries
chair guidance forward. `board`, `retro`, and `seal` are read-only. `suggest` is
worker-only and advisory: the Director promotes, marks duplicate, or ignores it,
and it writes no Intent, Branch, or Attempt.

## Convergence

- The first verified cover wins its Coverage key. Live siblings work on to their
  next Checkpoint, record a `crosscheck` of `agree`, `conflict`, or `unknown`,
  then stop cooperatively.
- A conflicting crosscheck is a warning and a chair decision; it leaves the
  verified cover in place.
- A required key with no verified cover and no open, claimed, or waiting Intent
  triggers a recovery round: a new Intent with a new angle or evidence, a
  validated wait, or retirement. Three unchanged rounds back off and raise a
  `CHAIR_ATTENTION` notice for four patrol intervals; it is advisory, does not
  stop Workers, and does not gate the Seal.
- Patrol wakes the Director in the main session with a code-computed digest;
  workers keep running until they report, the chair cancels them, or a lost claim
  ends their turn.
- `seal` requires every required key verified or retired, every Intent resolved
  or retired, every observed item promoted or retired, and every live Branch
  terminal. The Verdict is `proven`, `closed_with_gaps`, or `incomplete`.

## Budgets, checkpoints, and evidence

- Budgets are opt-in and unset by default. A cap gates new work only: a terminal
  outcome is always recorded, a running worker keeps running, and `BUDGET_OVERRUN`
  shows on the board and in the Seal.
- Every Coverage key may declare a `parallel` bound. `maxParallelPerKey` is the
  global hard cap and defaults to `0` (no global cap). The effective bound is the
  key value when the global is `0`, the smaller value when both are set, and the
  global value when the key omits one. A per-key `0` means no per-key limit; a
  non-zero global cap still applies.
- A Checkpoint records stage, evidence, and usage, holds the claim, and resumes
  without replaying an old transcript. `effortMs` and `checkpointEveryMs` are
  advisory brief windows; neither stops a worker.
- Evidence accepts `path:` files, directories, `manifest:` files, and `cmd:`
  assertions with expected and observed exit code, stdout, and stderr. `verify`
  reads recorded observations only, and command evidence adds context; a covered
  claim needs a hashed path or manifest.
- Director inspection is prompt-level read-only: read and analysis tools are
  open, and execution or file edits ask the chair first (see Tool discipline).

## Configuration

Persist settings on the `/settings` → Extensions page for Ariadne. The page holds
the plugin's configuration; `ARIADNE_CONFIG` is a JSON object that overrides the
page for one process. Settings are read once at session start, so a change applies
to the next session.

`/ariadne config` lists every key whose effective value differs from its built-in
default with the winning layer. To clear a stored key, run
`omp plugin config delete ariadne <key>`. `/ariadne config reset` restores the
built-in defaults for the rest of this session without changing stored plugin
settings or `ARIADNE_CONFIG`; both apply again next session.

```sh
# One-process override, not persistence.
ARIADNE_CONFIG='{"maxParallelPerKey":3,"patrolIntervalMs":300000,"staleAfterMs":900000}' \
  omp -e src/ariadne.ts
```

- **Autonomy and models**: `autonomy` (`autopilot`), `defaultTier` (`unset`,
  `fast`, `good`), `isolationPreset`
- **Authorization**: `authorization` (`true`), `authorizationStatement` (unset;
  replaces the premise)
- **Work limits**: `maxParallelPerKey` (`0`; global hard cap on active Intents
  per key; `0` = no global cap), `maxBranches`,
  `maxActiveBranches`, `maxAttemptsPerKey` (counts delivered Attempts),
  `minAttempts`, `maxWallClockMs`, `maxCandidateIntents`
- **Time and liveness**: `patrolIntervalMs` (`600000`; `0` disables; below `60000`
  falls back to the default), `staleAfterMs`, `autoReclaim`, `crosscheckWindowMs`
- **Advisory windows**: `effortMs`, `checkpointEveryMs`
- **Evidence**: `evidenceMaxBytes`, `evidenceTtlMs`, `rehashEvidence`
  (`false`)
- **Digest and artifacts**: `boardCompactTokens` (`2000`), `retroRecentAttempts`
  (`10`), `briefMaxTokens`, `artifactRoot` (`.omp/ariadne`), `sealReport`
  (`true`), `boardSnapshot` (`false`), `compactionDigest` (`true`), `lessons`
  (`false`)

Optional positive integers are unset by default; `0` clears one, except
`boardCompactTokens` and `retroRecentAttempts`, which keep their minimum.

## Artifacts

The Ledger lives in the omp session branch. Files are written under
`.omp/ariadne/`:

- `<campaign-id>/report-<timestamp>.md` — one report per Seal.
- `<campaign-id>/exports/{board,retro,seal}.md` and `.json` — explicit exports.
- `<campaign-id>/board.md` — board snapshot when `boardSnapshot` is enabled.
- `templates/<name>.json` — reusable contract templates.
- `lessons.md` — sealed-Campaign lessons when `lessons` is enabled.

## Development

```sh
bun test
bun run typecheck
```
