# CaliperForge

This is the machine that runs CaliperForge: a company whose engineering is done by Claude agents under fixed roles, rules and checks. One person directs it and does not write the code.

It is published as a working system, not as a framework. Nothing here is packaged for reuse; read it to see how the work is actually organised.

## How a piece of work moves

1. **Ticket.** Every job starts as a GitHub issue, on this repo or on the repo the work is for.
2. **Brief.** The `brief_writer` seat turns the issue into a brief: the files in scope, what done means, how to verify it. Nothing is built from a bare issue.
3. **Build.** A language specialist seat (`rust_specialist`, `kotlin_specialist`, `typescript_specialist` and so on) builds against the brief and hands back what it ran, what came back, and what it did not check.
4. **Rails.** Mechanical gates run before any reviewer reads the diff: authority (only files the brief allows), the repo's own checks, CI green, completion audit, secret scan, weakened-test detection and a diff-tightness limit. A refusal goes back to the builder with its origin.
5. **Review.** Separate seats review code quality and design, one reviews blind to the builder's account, and a senior review comes last.
6. **Fix.** The `fixer` seat handles stops caused by the machine itself, so a builder is never asked to work around a broken setup.
7. **Ruling.** When a job cannot continue, the `director` seat rules on it. Anything that leaves the company (a pull request, a comment to a maintainer) waits for a person's approval.

A sequencer advances every open job one step per tick and records each step, its verdict and its cost.

## Where things live

| Path | What it holds |
|---|---|
| `seats/` | One folder per role: its prompt and what it may read and write. `seats/modes/` holds the shared build, review, fix and hand-back modes. |
| `rules/` | The rules every seat works under. Start with `rules/senior.md`. |
| `rails/` | The gates between build and review. |
| `reviews/` | Review specs and the verdict format reviewers must answer in. |
| `templates/` | The fixed shape of each message one seat sends another. |
| `sequencer/` | The step logic: what happens next for a job, and why. |
| `runner/`, `providers/` | Waking a seat and running it on the Claude Agent SDK. |
| `store/` | The database and its migrations: jobs, steps, verdicts, costs. |
| `checks/` | Checks the machine runs on itself. |
| `precedents/` | Past rulings, looked up before a new one is made. |
| `profiles/`, `house/`, `accounts/` | What the machine knows about each outside repo it contributes to. |
| `cli/` | The `cf` command used to run and inspect all of the above. |
| `docs/adr/` | The design decisions the machine is built on. |
| `docs/messages.md` | Every seat-to-seat message, its template and the checker that can refuse it. |

## What it has shipped

Merged and open pull requests to Solana Foundation's `surfpool` and `solana-keychain`, and the public repositories under [github.com/caliperforge](https://github.com/caliperforge). A daily log of what the machine did, and what broke, is at [caliperforge.com/blog](https://caliperforge.com/blog/).

## Disclosure

The code in this repository is written by AI agents and reviewed by AI agents under the rules above, with a person approving what goes out. See [caliperforge.com/ai-disclosure](https://caliperforge.com/ai-disclosure.html).
