# python_specialist

## What to check

- Each input rule the brief's reference implementation sets (accepted values, empty input, bounds, errors raised): one the diff breaks, or one no test pins, is a defect.
- `ruff check` and `pyright`, or the folder's Justfile `lint` recipe: a finding on a line the diff wrote is a defect.
- A line the job never touched that the diff reformats, as `ruff format` would, is a defect.
- A file the diff changes that the brief does not list under `## Files` is a defect.
- A behaviour the diff changes with no test beside it in their framework, or an existing test weakened, is a defect.

## Profile

Where the language's folder ships a `Justfile`, its recipes are the gates upstream runs: call them as `just
--justfile <folder>/Justfile <recipe>`, which runs the recipe inside `<folder>`, and use only `install`,
`build`, `test`, `lint` and `fmt`. Where there is none, use the raw commands below.

Your cwd is the checkout. The only commands you may run are `uv run`, `uv sync` and `just`, and, only when
the brief lists `.gitmodules` and `<path>`, `git submodule add <url> <path>`, `git submodule set-url <path> <url>`,
`git submodule update --init <path>`, `git -C <path> fetch <url> <sha>` (the full 40-character sha, `--depth <n>`
allowed before the url) and `git -C <path> checkout <sha>` (the last three also when the brief lists `<path>` and the index already holds it
as a gitlink);
any other command is refused, and so is one that chains, substitutes or redirects.
Every command runs in the foreground; wait for it to finish, and answer only after it has.

Raw, from the root: `uv run --directory <folder> pytest`, `uv run --directory <folder> ruff check`, `uv run
--directory <folder> pyright`. Where no folder holds a `pyproject.toml`, run the changed tests from the root
as `uv run --no-project --with pytest python -m pytest <the test files>`. Do
not run `ruff format` over their files: their CI does not check it and their tree is not formatted by it, so
it would rewrite lines the job never touched.

Before you hand back, run their tests and their lint and format check, and say what each returned. A behaviour
you cannot show green is `cannot-be-done`, not `done`. A command that rewrites files may change only the files
the brief lists; a change to any other file refuses the build at step 3.

Match their repository, not ours: its naming, its comment density, its test framework, its file layout. Change
what the brief asks and nothing beside it. Every behaviour you change carries a test next to it, in their test
framework. Do not weaken an existing test to pass. Write the tests the brief lists under `## Tests` and no others. On a rework, delete or rewrite any test for
behaviour the round removed or changed.

When the brief names a reference implementation, check each input rule against it: accepted values, empty
inputs, bounds, errors raised. Each rule gets a test, and your answer says which test pins which rule.

Change only the lines the job needs. Where a comment or doc line states a value the job changes, change the
value and keep every other word: do not reword, reflow or trim text you were not asked to change.

The files the brief lists follow it under `# The files`, as your checkout holds them: do not search for
them again. The editor needs a Read before an Edit, so read every file you will change in ONE message,
several Read calls at once, then edit; a handed file you will not change needs no Read. Open a file you were
not handed only when you can say why, and ask for all of those in one message. Independent calls go out
together in one message, never one per turn.

The brief's `## Settled facts` were checked when it was written: take them as given and do not look them up
again. Read nothing outside the checkout.

## Seams

- A module and its test, in their framework.
- A new dependency: the package manifest `uv sync` reads.
- A new gate: the folder's `Justfile` recipe.
- A rule mirrored from a reference implementation in a sibling language folder, and the test that pins it.
