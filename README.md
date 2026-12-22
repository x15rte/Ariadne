# Ariadne

Ariadne is an omp extension that runs a development goal as a tracked, parallel
Campaign: a falsifiable Contract sets the goal; the Director (the main agent)
splits it into Intents, dispatches Workers on Branches, and records their
Attempts as evidence; the Seal yields a Verdict (`proven`, `closed_with_gaps`,
or `incomplete`).

Ariadne is additive: Campaign tools, a status line, and Director guidance sit
beside omp's built-in tools and runtime. Workers are ordinary `task` agents; an
append-only Ledger on the session branch is the single source of truth, so work
survives restarts.

## Install

Requires omp; Bun for development.

```sh
omp plugin install github:x15rte/Ariadne
```

From a checkout:

```sh
omp -e src/ariadne.ts
```

## Use

```text
/ariadne
/ariadne on Start the campaign.
```

Bare `/ariadne` enters Ariadne mode; `/ariadne on [directive]` enters and sends
a non-blank directive to the Director. Talk to the Director in the normal
composer. `/ariadne off` leaves mode while Workers keep running; Campaign tools
refuse calls until `/ariadne` is active again.

`/ariadne help` prints the live reference for commands, Autonomy, Policy,
tools, configuration, and artifacts; `/ariadne help <path>` prints one command's
page.

Autonomy defaults to `autopilot` (auto-confirm the Contract and every revision);
`chair` confirms the Contract and revisions; `observer` reports only. The
Director and Worker prompts carry an authorization and rules-of-engagement block
by default; set `authorization: false` to remove it.

## Configuration

Settings persist on `/settings` → Extensions; `ARIADNE_CONFIG` (JSON) overrides
them for one process, and settings are read once at session start. The command
`/ariadne config` lists settings that differ from built-in defaults with their
source; `/ariadne help` lists every key with its default and special values.
When `lessons` is enabled (off by default), each Seal with an Attempt writes
one bounded Lesson block to `lessons.md`.

## Artifacts

The Ledger lives in the session branch. Files go under `artifactRoot` (default
`.omp/ariadne`): per-Campaign reports and `exports/`, optional `board.md`,
`templates/`, and `lessons.md`.

## Development

```sh
bun test
bun run typecheck
```
