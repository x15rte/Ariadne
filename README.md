# Ariadne

A campaign layer for omp. A director plans, workers execute, and a replayable ledger
gates `seal` on verified evidence. Ariadne is additive: it adds campaign tools and
prompt guidance without changing omp's built-in tools or runtime.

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

The chair talks to the director in the normal composer. The director proposes the
contract, opens branches, dispatches `task` workers, and records evidence.

## Commands

- `/ariadne <goal>` — enter and send a goal
- `/ariadne board` — coverage, branches, frontier, and blockers
- `/ariadne retro` — attempts, angles, evidence, and terminal reasons
- `/ariadne done` — print the last seal report
- `/ariadne off` — leave Ariadne; workers stay alive

Campaign artifacts are written under `.omp/ariadne/`.

## Verify

```sh
bun test
bun run typecheck
```
