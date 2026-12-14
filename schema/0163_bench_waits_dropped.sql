-- legacy_alter_table keeps the rename from re-resolving the views that read `plans`.
PRAGMA legacy_alter_table = ON;

CREATE TABLE plans_new (
  id          INTEGER PRIMARY KEY,
  pipe_id     INTEGER NOT NULL REFERENCES pipes(id),
  target_id   INTEGER REFERENCES targets(id),
  template    TEXT NOT NULL CHECK (template IN ('pr_path', 'research', 'comms', 'bench', 'account')),
  state       TEXT NOT NULL CHECK (state IN ('queued', 'running', 'blocked_on_ceo', 'halted', 'done', 'refused')),
  queued_at   TEXT NOT NULL CHECK (queued_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'),
  step        INTEGER NOT NULL DEFAULT 0 CHECK (step BETWEEN 0 AND 10),
  retries     INTEGER NOT NULL DEFAULT 0 CHECK (retries BETWEEN 0 AND 1),
  head_digest TEXT CHECK (head_digest IS NULL OR (length(head_digest) = 64 AND head_digest GLOB '[0-9a-f]*')),
  priority    INTEGER NOT NULL DEFAULT 1 CHECK (typeof(priority) = 'integer' AND priority BETWEEN 0 AND 9),
  lane        TEXT CHECK (lane IS NULL OR lane IN ('machine', 'comms', 'research', 'bench', 'site', 'loupe', 'rubin', 'fuzzrig', 'keychaindiff', 'paydesk')),
  seat        TEXT CHECK (seat IS NULL OR seat GLOB '[a-z][a-z0-9_]*'),
  origin      TEXT CHECK (origin IS NULL OR origin GLOB 'https://github.com/*/issues/[0-9]*'),
  wait_reason TEXT CHECK (wait_reason IS NULL OR wait_reason IN (
    'ceo_batch', 'target_approval', 'ready_proof', 'target_parked', 'token_ceiling',
    'leased', 'over_cap', 'lane_over_cap', 'no_step_map', 'file_overlap'
  )),
  waits_on    INTEGER REFERENCES plans(id),
  title       TEXT,
  what        TEXT,
  why         TEXT,
  ends        TEXT,
  held_by     TEXT CHECK (held_by IN ('ceo', 'coo')),
  held_why    TEXT CHECK (instr(held_why, char(10)) = 0),
  held_until  TEXT,
  CHECK (template <> 'pr_path' OR target_id IS NOT NULL OR origin IS NOT NULL),
  CHECK ((lane IS NULL) = (origin IS NULL)),
  CHECK (origin IS NULL OR seat IS NOT NULL)
);
INSERT INTO plans_new (id, pipe_id, target_id, template, state, queued_at, step, retries, head_digest, priority,
    lane, seat, origin, wait_reason, waits_on, title, what, why, ends, held_by, held_why, held_until)
  SELECT id, pipe_id, target_id, template, state, queued_at, step, retries, head_digest, priority,
    lane, seat, origin, CASE WHEN wait_reason IN ('bench_score_busy', 'bench_night') THEN NULL ELSE wait_reason END,
    waits_on, title, what, why, ends, held_by, held_why, held_until FROM plans;
DROP TABLE plans;
ALTER TABLE plans_new RENAME TO plans;

PRAGMA legacy_alter_table = OFF;

CREATE UNIQUE INDEX plans_one_per_issue ON plans (origin) WHERE origin IS NOT NULL;
CREATE UNIQUE INDEX plans_one_comms ON plans (title) WHERE template = 'comms';

CREATE TRIGGER plans_leave_batch_on_approval BEFORE UPDATE OF step ON plans
WHEN NEW.template = 'pr_path' AND NEW.step > 7 AND NOT EXISTS (
  SELECT 1 FROM deliverables d JOIN approvals a ON a.id = d.approval_id
  WHERE d.plan_id = NEW.id AND d.state IN ('approved', 'pushed')
    AND d.id = (SELECT max(id) FROM deliverables WHERE plan_id = NEW.id)
    AND a.subject_kind = 'plan' AND a.subject_id = NEW.id
    AND a.decision = 'approved' AND a.subject_digest = NEW.head_digest
    AND (a.who = 'ceo' OR (a.who = 'gates' AND NEW.origin IS NOT NULL))
)
BEGIN SELECT RAISE(ABORT, 'no ceo approval row for this plan at the head the ready gate proved'); END;

CREATE TRIGGER plans_held_on_entry AFTER UPDATE OF state ON plans
WHEN OLD.state <> 'blocked_on_ceo' AND NEW.state = 'blocked_on_ceo'
BEGIN UPDATE plans SET held_by = 'coo' WHERE id = NEW.id; END;

CREATE TRIGGER plans_held_on_exit AFTER UPDATE OF state ON plans
WHEN OLD.state = 'blocked_on_ceo' AND NEW.state <> 'blocked_on_ceo'
BEGIN UPDATE plans SET held_by = NULL, held_why = NULL, held_until = NULL WHERE id = NEW.id; END;

CREATE TABLE decisions_new (
  id          INTEGER PRIMARY KEY,
  plan        INTEGER NOT NULL REFERENCES plans(id),
  step        INTEGER NOT NULL CHECK (step BETWEEN 0 AND 9),
  wait_reason TEXT NOT NULL CHECK (wait_reason IN (
    'ceo_batch', 'target_approval', 'ready_proof', 'target_parked', 'token_ceiling',
    'leased', 'over_cap', 'lane_over_cap', 'no_step_map', 'file_overlap', 'blocked_on_ceo', 'long_job'
  )),
  verb        TEXT NOT NULL CHECK (verb IN (
    'retry', 'return', 'halt', 'next', 'clear', 'split', 'ask_ceo', 'ask_coo', 'widen'
  )),
  why         TEXT NOT NULL CHECK (length(trim(why)) BETWEEN 1 AND 200),
  evidence    TEXT CHECK (evidence IS NULL OR length(trim(evidence)) > 0),
  tokens      INTEGER NOT NULL DEFAULT 0 CHECK (tokens >= 0),
  at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  applied     TEXT CHECK (applied IS NULL OR applied IN ('applied', 'escalated', 'capped'))
);
INSERT INTO decisions_new (id, plan, step, wait_reason, verb, why, evidence, tokens, at, applied)
  SELECT id, plan, step, CASE WHEN wait_reason IN ('bench_score_busy', 'bench_night') THEN 'over_cap' ELSE wait_reason END,
    verb, why, evidence, tokens, at, applied FROM decisions;
DROP TABLE decisions;
ALTER TABLE decisions_new RENAME TO decisions;
CREATE INDEX decisions_by_plan ON decisions (plan, id);
