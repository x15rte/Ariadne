# Ariadne

Ariadne is an omp extension that runs a larger development goal as a tracked,
parallel Campaign: the Director (the main agent) splits the goal into Intents,
sends Workers on separate Branches to try approaches or gather evidence,
verifies their Attempts, and Seals the result with a Verdict (`proven`,
`closed_with_gaps`, or `incomplete`).

Ariadne is additive: it adds Campaign tools, a status line, and Director
guidance alongside omp's built-in tools and runtime. Workers are ordinary
`task` agents, and an append-only Ledger in the session is the Campaign's
single source of truth, so work survives restarts and can be reviewed.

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

## Start a Campaign

```text
/ariadne
/ariadne on Start the campaign.
```

Bare `/ariadne` enters Ariadne mode; `/ariadne on [directive]` enters and sends
a non-blank directive to the Director. Entry posts a short on-mode status
message and appends the conditional Director block to the end of the system
prompt on main-agent prompt turns for the rest of the branch. That block holds
the Director protocol and follows the latest `<ariadne-mode>` transcript
message. Leaving and re-entering append only short status messages, so after
first entry the system prompt and Campaign tools stay unchanged. Every
invocation resolves through one strict command tree; unknown or malformed input
reports `UNKNOWN_COMMAND` or `BAD_USAGE` with no side effects. The Chair and the
Director talk in the normal composer. The Director drives the phases below;
`/ariadne help` prints the live reference on or off a Campaign, and
`/ariadne help <command path...>` or `/ariadne <command path...> --help` prints
one command's detailed page.

## How a Campaign runs

1. **Contract** — one falsifiable goal, the Coverage keys that must be proven or
   explicitly retired, constraints, and an optional budget.
2. **Intents** — the Director promotes observed items and candidate Intents
   into Intents. An Intent with no live Branch sits on the Intent frontier.
3. **Branches** — `open_branch_for_intent` claims one Intent and opens its
   Branch; `open_branch` and `open_wave` create the Intent first. One live Branch
   per Intent; one angle per Branch. Parallelism follows the bound rules under
   Budgets.
4. **Attempts** — a recorded Worker report is an Attempt; it carries `status`,
   `summary`, `facts`, `evidence`, and `candidateIntents`. A `progress` report is
   a Checkpoint.
5. **Verify** — `verify` hashes the covering Attempt's path evidence; only then
   does a Coverage key count as covered.
6. **Seal** — returns a Verdict and writes the report.

## Commands

| Command | Effect |
| --- | --- |
| `/ariadne` | Enter Ariadne mode without a directive; posts a short on-mode status message and enables the system-prompt Director block. |
| `/ariadne on [directive]` | Enter Ariadne mode; posts a short on-mode status message and sends a non-blank directive to the Director after entry. Reports `MODE_ALREADY_ACTIVE` while active without sending the directive. |
| `/ariadne off` | Append a short off-mode status message and leave Ariadne mode; Workers stay alive and Campaign tools stay listed but refuse calls until `/ariadne`; already off is an info no-op. |
| `/ariadne help [path...]` | Print the reference index, or detailed help for one command path such as `config reset`; `<command path...> --help` shows the same detailed page. |
| `/ariadne config` | List settings that differ from their built-in defaults, with the winning layer and the command that clears a stored key. |
| `/ariadne config reset` | Restore built-in defaults for the rest of this session; stored plugin settings and `ARIADNE_CONFIG` are untouched. |
| `/ariadne board [--overlay]` | Requires Ariadne mode on. Campaign digest: coverage, both frontiers, Branch states, observed items, decisions, blockers; `--overlay` opens the read-only overlay when available and otherwise posts the digest as a message. |
| `/ariadne retro` | Requires Ariadne mode on. Attempts by Coverage key with angle, model, outcome, and review. |
| `/ariadne export <board\|retro\|seal>` | Requires an active Campaign. Write Markdown and JSON under the Campaign's `exports` directory; `board` and `retro` require Ariadne mode on, while `seal` requires an existing Seal receipt and works while Ariadne mode is off. |
| `/ariadne hint <text>` | Requires Ariadne mode on and non-blank text. Append durable Chair guidance as a Hint carried into every later Worker brief. |
| `/ariadne steer <branch> <text>` | Requires Ariadne mode on and non-observer Autonomy. Send Steer text to the live Branch's Worker and record the Steer in the Ledger only after delivery succeeds. |
| `/ariadne cancel` | Requires Ariadne mode on and non-observer Autonomy. Cancel every live Branch, continuing past per-Branch failures; zero live Branches is an info no-op. |
| `/ariadne seal [note]` | Requires Ariadne mode on. Journal a non-blank Chair note, run the Seal, and post the report; a Campaign without a Contract seals with the normal `incomplete` verdict. |
| `/ariadne new [--template <name>]` | Confirm a new omp session and Campaign, optionally applying a Contract template loaded from `<artifactRoot>/templates/<name>.json`, then enter Ariadne mode with a short on-mode status message and the system-prompt Director block. |
| `/ariadne autonomy <chair\|autopilot\|observer> [directive]` | Set the Autonomy preset, entering Ariadne with it when off, and send a non-blank directive after the switch or entry; `observer` requires an existing Contract. |

Flags are long and explicit: `--overlay` on `board`, `--template <name>` on
`new`, and `--help` after a command path. Subcommands and flags are exact
lowercase tokens.

## Autonomy

Autonomy is a three-value preset over two axes: whether a Contract change waits
for the Chair, and whether the Director participates.

- `autopilot` (default) — auto-confirm the Contract and every revision; the Ledger
  journals each skipped confirmation. Active participation.
- `chair` — confirm the Contract and every revision; a denial blocks. Active
  participation.
- `observer` — reports only; a mid-Campaign switch that needs an existing
  Contract. Allowed tools are `report`, `verify`, `hint`, `board`, `retro`, and
  `seal`; all other Campaign tools, `task`, Steer, and cancel of live Branches
  are refused.

A persisted Campaign replays the Autonomy recorded in its `mode` event, so
upgrading never flips a recorded value. The setting seeds only a new Campaign. A
new Campaign seeded with `observer` starts in `autopilot` with a warning, because
`observer` needs a Contract to observe.

## Authorization

The Director prompt and every Worker brief carry an Authorization and rules of
engagement block. It is on by default. Upgrading applies the block to existing
Campaigns immediately, because prompt policy is runtime configuration rather
than Ledger state; no migration event is written. The block records that the
Chair owns the target or holds authorization from its owner, that the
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

When a provider blocks a request at the account or API layer, Ariadne records
the result as Blocked with the provider's message.

## Tool discipline

Tool discipline is prompt-level. The Director's surface is read-only inspection
(`read`, `grep`, `glob`, `find`, `ast_grep`, `web_search`, read-only `lsp`), the
Campaign tools, `task`, `wait`, `todo`, the Worker channel, and `out://` for
reports. Execution and file edits need the Chair's go-ahead; a Chair-granted
action is a one-off. Unclassified MCP, custom, computer, debug, and github tools
are read-only unless the Chair says otherwise. The transcript is the audit
surface: the guard writes no tool-policing record.

The policy guard keeps only the invariants a prompt cannot guarantee: observer
Autonomy reports only and cannot Steer Workers or cancel live Branches; an
isolated `task` requires a
live Branch opened under the configured isolation preset; `chair` Autonomy
confirms the Contract; and while Ariadne mode is off, Campaign tool calls are
refused until `/ariadne`.

## Campaign tools

**Frame and work.** `contract` fixes or revises the frame: additive revisions run
beside live work, destructive ones need no live Branch. `add_intents` promotes or
retires observed items in one batch and settles Worker suggestions.
`open_branch_for_intent` opens a Branch for one Intent, records no Attempt, and
returns the brief and the next call shape; `open_branch` and `open_wave` create
the Intent first.

**Report and reconcile.** `report` records one Attempt from the Worker's
structured report: `status`, `summary`, `facts`, `evidence`, and
`candidateIntents`; `verify` hashes path evidence. `attach` rebinds a revived
parked agent, `adopt` binds an untracked one. `cancel` kills the Worker, records
a canceled Attempt, releases the Claim, and resolves the Intent in one
transition. `correct` redirects a live Branch inside its brief; `resume`
continues an interrupted Branch from its Checkpoint.

**Decide and close.** `record_decision` records one crosscheck or Chair decision,
optionally tied to a Branch, Intent, or Coverage key; the board and the Seal
report show it, and it changes no coverage, Claim, or Verdict. `hint` carries
Chair guidance forward. `board`, `retro`, and `seal` are read-only. `suggest` is
Worker-only and advisory: the Director promotes, marks duplicate, or ignores it,
and it writes no Intent, Branch, or Attempt.

## Convergence

- The first verified cover wins its Coverage key. Live siblings work on to their
  next Checkpoint, record a `crosscheck` of `agree`, `conflict`, or `unknown`,
  then stop cooperatively.
- A conflicting crosscheck is a warning and a Chair decision; it leaves the
  verified cover in place.
- A required key with no verified cover and no open, claimed, or waiting Intent
  triggers a recovery round: a new Intent with a new angle or evidence, a
  validated wait, or retirement. Three unchanged rounds back off and raise a
  `CHAIR_ATTENTION` notice for four patrol intervals; it is advisory, does not
  stop Workers, and does not gate the Seal.
- Patrol is the fixed-interval wake in the main session: while the Director is
  idle it sends a code-computed digest only when work is actionable — a Recovery
  round, an open Intent without a live Branch, an open Observed item or
  Suggestion, a Branch alert (an eligible effort window, orphaned or quiet
  liveness, or a stall when `staleAfterMs` is configured), or a budget overrun.
  Healthy live work alone does not wake it. Persistent actionable conditions
  repeat each interval; Recovery rounds keep their three-round `CHAIR_ATTENTION`
  backoff. Workers keep running until they report, the Chair cancels them, or a
  lost Claim ends their turn.
- `seal` requires every required key verified or retired, every Intent resolved
  or retired, every observed item promoted or retired, and every live Branch
  terminal. The Verdict is `proven`, `closed_with_gaps`, or `incomplete`.

## Budgets, Checkpoints, and evidence

- Budgets are opt-in and unset by default. The Contract `budget` accepts
  `maxBranches`, `maxAttemptsPerKey`, `maxWallClockMs`, `maxActiveBranches`,
  `maxTokens`, and `maxCost` (in `UsageRecord.cost` units). Values are positive;
  omitting a field means unlimited, and lowering any field is a destructive
  revision. `maxBranches` blocks new dispatch on every Branch-creating path,
  including `resume`; reaching `maxTokens` or `maxCost` blocks new dispatch with
  `BUDGET_TOKENS` or `BUDGET_COST`. `maxAttemptsPerKey`, `maxWallClockMs`, and
  `maxActiveBranches` are advisory.
- Omitted `maxBranches`, `maxAttemptsPerKey`, `maxWallClockMs`, and
  `maxActiveBranches` fall back to their optional host config limits; Contract
  values override config. `maxTokens` and `maxCost` exist only in the Contract
  budget and have no config keys.
- A cap gates new work only: a terminal outcome or checkpoint is always recorded,
  a running Worker keeps running, and `BUDGET_OVERRUN` shows on the Board and
  Retro, in Seal warnings, and wakes Patrol using known per-spawn usage; partial
  usage reports only known totals. `maxActiveBranches` also shows an
  `ACTIVE_BRANCH_LIMIT` attention line on the Board and Retro.
- Every Coverage key may declare a `parallel` bound. `maxParallelPerKey` is the
  global hard cap and defaults to `0` (no global cap). The effective bound is the
  key value when the global is `0`, the smaller value when both are set, and the
  global value when the key omits one. A per-key `0` means no per-key limit; a
  non-zero global cap still applies.
- A Checkpoint records stage, evidence, and usage, holds the Claim, and resumes
  without replaying an old transcript. `effortMs` and `checkpointEveryMs` are
  advisory brief windows; neither stops a Worker.
- Evidence accepts `path:` files, directories, `manifest:` files, and `cmd:`
  assertions with expected and observed exit code, stdout, and stderr. `verify`
  reads recorded observations only, and command evidence adds context; a covered
  Claim needs a hashed path or manifest.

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
ARIADNE_CONFIG='{"maxParallelPerKey":3,"patrolIntervalMs":300000,"staleAfterMs":900000}' \
  omp -e src/ariadne.ts
```

- **Autonomy and models**: `autonomy` (`autopilot`), `defaultTier` (`unset`,
  `fast`, `good`), `isolationPreset`
- **Authorization**: `authorization` (`true`), `authorizationStatement` (unset;
  replaces the premise)
- **Work limits**: `maxParallelPerKey` (`0`; global hard cap on active Intents
  per key; `0` = no global cap), `maxBranches`, `maxActiveBranches`,
  `maxAttemptsPerKey` (counts delivered Attempts), `minAttempts`,
  `maxWallClockMs`, `maxCandidateIntents`. `maxBranches`, `maxActiveBranches`,
  `maxAttemptsPerKey`, and `maxWallClockMs` are optional host fallbacks when the
  Contract budget omits them; `maxTokens` and `maxCost` are Contract-only and
  have no config key.
- **Time and liveness**: `patrolIntervalMs` (`600000`; actionable-only wakes;
  `0` disables; below `60000` falls back to the default), `staleAfterMs`,
  `autoReclaim`, `crosscheckWindowMs`
- **Advisory windows**: `effortMs`, `checkpointEveryMs`
- **Evidence**: `evidenceMaxBytes`, `evidenceTtlMs`, `rehashEvidence`
  (`true`; re-hashes path evidence at Seal and warns without downgrading a
  verified Branch)
- **Digest and artifacts**: `boardCompactTokens` (`0`; unlimited),
  `retroRecentAttempts` (`0`; unlimited), `briefMaxTokens`, `artifactRoot`
  (`.omp/ariadne`), `sealReport` (`true`), `boardSnapshot` (`false`),
  `compactionDigest` (`true`)
- **Lessons**: `lessons` (`false`; off by default),
  `lessonsMaxBlocks` (`50`; positive integer), `lessonsMaxBytes` (`65536`;
  positive integer). When enabled, every Seal with at least one Attempt writes
  one flat Markdown Lesson block under the artifact root; retention keeps the
  newest block and drops oldest complete `##` blocks until both limits are
  met. Worker and Director free text is wrapped in the untrusted-data
  boundary; raw evidence values are omitted. When enabled, the Director prompt
  and each Worker brief carry a Lessons pointer to `lessons.md` for advisory
  guidance at Campaign start or during a Recovery round. A Lesson is guidance,
  never evidence. There is no embeddings, vector store, or retrieval service.

Optional positive integers are unset by default; `0` clears one. For
`boardCompactTokens` and `retroRecentAttempts`, `0` means unlimited while a
non-zero value still caps the compact Board or recent Retro rows.
`lessonsMaxBlocks` and `lessonsMaxBytes` require positive integers; `0` or an
invalid value warns and falls back to the default.

## Artifacts

The Ledger lives in the omp session branch. Files are written under
`.omp/ariadne/`:

- `<campaign-id>/report-<timestamp>.md` — one report per Seal.
- `<campaign-id>/exports/{board,retro,seal}.md` and `.json` — explicit exports.
- `<campaign-id>/board.md` — board snapshot when `boardSnapshot` is enabled.
- `templates/<name>.json` — reusable Contract templates.
- `lessons.md` — flat Markdown Lessons from sealed Campaigns when `lessons` is
  enabled, bounded by `lessonsMaxBlocks` and `lessonsMaxBytes`.

## Development

```sh
bun test
bun run typecheck
```
