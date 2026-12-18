Every hard-coded limit in sequencer/, templates/, providers/ and store/ has a row here; `checks/tests/limits.test.ts` fails on one that has none.

## No reason given

For the COO to keep, change or remove.

| file:line | name | value | commit | ticket | reason |
| --- | --- | --- | --- | --- | --- |
| `sequencer/checks.ts:21` | `CAP` | 10 min | 045c100e | none | no reason given |
| `sequencer/checks.ts:24` | `XCODE_CAP` | 25 min | e1be27f2 | #126 | no reason given |
| `sequencer/checks.ts:30` | `MAX` | 64 MiB output buffer | 045c100e | none | no reason given |
| `sequencer/brief.ts:16` | `CEILING` | 100 lines | 33754083 | #185 | no reason given |
| `sequencer/fixer.ts:52` | `FIX_WALL` | 400,000 tokens (passed as `Packet.wall`, `providers/kind.ts:28`; not 400 s) | bced2c2b | none | no reason given |
| `sequencer/index.ts:173` | `CHAIN_MINUTES` | 45 min | 787c4ed3 | #78 (bounds chained steps, gives no minutes) | no reason given |
| `sequencer/handover.ts:6` | `CAP` | 1500 lines | 09d25833 | #132 | no reason given |
| `sequencer/upstream.ts:19` | `CAP` | 100,000 bytes | 91120d0c | #561 ("a size cap per file", no value) | no reason given |
| `sequencer/live.ts:13` | `LIVE_CAP` | 1 h | b174eafa | #1776 | no reason given |
| `store/leases.ts:15` | `CEILING_MS` | 3 h | a52fafa1 | #65 | no reason given |

## Reason given

| file:line | name | value | commit | ticket | reason |
| --- | --- | --- | --- | --- | --- |
| `sequencer/checks.ts:26` | `SUITE_CAP` | 45 min | 8d7275e7 | #1407 | "the cap covers the full suite's runtime": `npm run test` was killed at the 10-min cap with no red on three checkouts in a row |
| `templates/extract.ts:44` | `CAP` | 1 h | b87c59b4 | #1842 | the forge build waits on "the bench's own time limit, not an agent's 30-minute command limit": a via-IR rebuild of 190 files missed 30 min three times |
| `templates/smoke.ts:28` | `SLITHER_MAX_BUILD_INFO_BYTES` | 2,000,000 bytes | f61ccb1a | #1940 | COO ruling 2026-11-07: about 25× the 77,876-byte fixture, 12× under Euler's 24 MB |
| `templates/fixturn.ts:26` | `TURNS` | 5 | c5a473eb | #1755 | COO ruling 2026-10-31: one stop rule, 2 turns with no progress or 5 at most; a fix turn should cost 1–2M tokens, not the 38.5M of a phase rerun |
| `providers/claude-agent-sdk/index.ts:16` | `IDLE_TURNS` | 20 | a67e2cd2 | #189 | "stops (`run.idle`) before the 5M wall would" |
