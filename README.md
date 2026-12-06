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
   explicitly retired, constraints, and an optional budget.
2. **Intents** — the Director promotes observed items and worker suggestions
   into Intents. An Intent with no live Branch sits on the Intent frontier.
3. **Branches** — `open_attempt` claims one Intent and opens its Branch;
   `open_branch` and `open_wave` create the Intent first. One live Branch per
   Intent, one angle per Branch, up to `maxParallelPerKey` Branches per Coverage
   key.
4. **Attempts** — a recorded Worker report is an Attempt. A `progress` report is
   a Checkpoint: it holds the claim and can be resumed.
5. **Verify** — `verify` hashes the covering Attempt's path evidence; only then
   does a Coverage key count as covered.
6. **Seal** — returns a Verdict and writes the report.

## Commands

| Command | Effect |
| --- | --- |
| `/ariadne [<goal>]` | Enter Ariadne; the optional goal becomes the Director's opening directive. |
| `/ariadne help` | Print the reference — commands, Autonomy values, tools, settings, artifacts. |
| `/ariadne board [overlay]` | Campaign digest: coverage, both frontiers, branch states, observations, blockers; `overlay` opens the read-only TUI. |
| `/ariadne retro` | Attempts by key with angle, model, outcome, and review. |
| `/ariadne export board\|retro\|seal` | Write Markdown and JSON under the Campaign's `exports` directory; `seal` needs a receipt. |
| `/ariadne hint <text>` | Append durable guidance carried into every later brief. |
| `/ariadne tell <branch> <text>` | Recorded steer to a live worker. |
| `/ariadne stop` | Cancel every live Branch atomically. |
| `/ariadne done [note]` | Run the Seal and post the report; the note is journaled. |
| `/ariadne new [--template <name>]` | New session and Campaign, optionally from a contract template. |
| `/ariadne autonomy <chair\|autopilot\|observer> [directive]` | Set the posture, entering Ariadne with it when off. |
| `/ariadne override <action>` | Arm a one-shot chair override for one worker-reserved action. |
| `/ariadne off` | Leave Ariadne; workers stay alive. |

## Autonomy

The default is `autopilot`: the Director fixes the Contract and its additive
revisions, and the Ledger journals each skipped confirmation. `chair` waits for
confirmation on the Contract and every revision, and a denial blocks.
`observer` reports only: no Contract, no Branches, no dispatch, no steering.

A persisted Campaign replays the Autonomy recorded in its `mode` event, so
upgrading never flips a recorded posture. The setting seeds only a new Campaign.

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
the provider's message. The block does not change the policy guard's tool
permissions.

## Campaign tools

**Frame and work.** `contract` fixes or revises the frame: additive revisions run
beside live work, destructive ones need no live Branch. `add_intents` promotes or
retires observed items in one batch and settles worker suggestions.
`open_attempt`, `open_branch`, and `open_wave` open work and return the brief and
the next call shape.

**Report and reconcile.** `report` records one Attempt from the Worker envelope;
`verify` hashes path evidence. `attach` rebinds a revived parked agent, `adopt`
binds an untracked one. `cancel` kills the worker, records a canceled Attempt,
releases the claim, and resolves the Intent in one transition. `correct`
redirects a live Branch inside its brief; `resume` continues an interrupted
Branch from its Checkpoint.

**Read and close.** `hint` carries chair guidance forward. `board`, `retro`, and
`seal` are read-only. `suggest` is worker-only and advisory: the Director
promotes, marks duplicate, or ignores it, and it writes no Intent, Branch, or
Attempt.

## Convergence

- The first verified cover wins its Coverage key. Live siblings work on to their
  next Checkpoint, record a `crosscheck` of `agree`, `conflict`, or `unknown`,
  then stop cooperatively.
- A conflicting crosscheck is a warning and a chair decision; it leaves the
  verified cover in place.
- A required key with no verified cover and no open or claimed Intent triggers a
  recovery round: a new Intent with a new angle or evidence, a validated wait, or
  retirement. Three unchanged rounds back off and raise `CHAIR_ATTENTION`.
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
- `maxParallelPerKey` defaults to 2; `0` removes the per-key cap.
- A Checkpoint records stage, evidence, and usage, holds the claim, and resumes
  without replaying an old transcript. `effortMs` and `checkpointEveryMs` are
  advisory brief windows; neither stops a worker.
- Evidence accepts `path:` files, directories, `manifest:` files, and `cmd:`
  assertions with expected and observed exit code, stdout, and stderr. `verify`
  reads recorded observations only, and command evidence adds context; a covered
  claim needs a hashed path or manifest.
- Director inspection is read-only: `bash` and write tools stay blocked, and
  `/ariadne override <action>` arms a single scoped call. Add a read-only MCP
  tool to `readOnlyTools` to expose it directly.

## Configuration

`ARIADNE_CONFIG` takes a JSON object; the plugin settings page under `/settings`
→ Extensions exposes the same keys. Settings are read once at session start, so a
change applies to the next session, and `ARIADNE_CONFIG` wins for one process.

```sh
ARIADNE_CONFIG='{"maxParallelPerKey":3,"patrolIntervalMs":300000,"staleAfterMs":900000}' \
  omp -e src/ariadne.ts
```

- **Posture and models**: `autonomy` (`autopilot`), `defaultTier` (`unset`,
  `fast`, `good`), `isolationPreset`, `readOnlyTools` (comma-separated allowlist)
- **Authorization**: `authorization` (`true`), `authorizationStatement` (unset;
  replaces the premise)
- **Work limits**: `maxParallelPerKey` (`2`; `0` = no per-key cap), `maxBranches`,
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
