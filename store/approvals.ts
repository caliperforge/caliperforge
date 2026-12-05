import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Db } from './index.ts'

const Signed = z.object({ id: z.int() })

type SubjectKind = 'target' | 'plan' | 'proposal' | 'deliverable' | 'override' | 'publish'

export function digestOf(bytes: string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** `approvals.subject_digest` is 64 hex wide; a git object name is 40. */
export function headDigest(sha: string): string {
  return digestOf(sha.trim())
}

/** A second lap can land on the same bytes; signing them again re-dates the one row rather than colliding with it. */
export function decide(db: Db, kind: SubjectKind, id: number, digest: string, reason: string | null): number {
  const row = db.prepare(`INSERT INTO approvals
    (subject_kind, subject_id, subject_digest, who, decision, reason, approved_at)
    VALUES (?, ?, ?, 'ceo', ?, ?, ?)
    ON CONFLICT (subject_kind, subject_id, subject_digest, decision)
      DO UPDATE SET approved_at = excluded.approved_at
    RETURNING id`)
    .get(kind, id, digest, reason === null ? 'approved' : 'refused', reason, new Date().toISOString()) as { id: number }
  return row.id
}

/**
 * An internal plan lands on the gates alone, so the row that settles its deliverable is signed
 * `gates`. The store takes that signature on a plan approval and nowhere else, and the step-7 trigger
 * reads it only when the plan names an origin — a stranger's repo still needs the `ceo` row for ready.
 */
export function gates(db: Db, plan: number, digest: string): number {
  const row = db.prepare(`INSERT INTO approvals
    (subject_kind, subject_id, subject_digest, who, decision, reason, approved_at)
    VALUES ('plan', ?, ?, 'gates', 'approved', NULL, ?)
    ON CONFLICT (subject_kind, subject_id, subject_digest, decision)
      DO UPDATE SET approved_at = excluded.approved_at
    RETURNING id`).get(plan, digest, new Date().toISOString()) as { id: number }
  return row.id
}

/**
 * The row step 8 sends on. Its clause is the step-7 trigger's and `hooks/pre-push`'s, word for
 * word: the `ceo` row, or the gates' on a plan that names an origin. All three fences read
 * the same sentence, so none of them can drift into taking a signature the others would refuse.
 */
export function signedHead(db: Db, plan: number, digest: string): number | null {
  const row = db.prepare(`SELECT a.id FROM approvals a JOIN plans p ON p.id = a.subject_id
    WHERE a.subject_kind = 'plan' AND a.subject_id = ? AND a.subject_digest = ? AND a.decision = 'approved'
      AND (a.who = 'ceo' OR (a.who = 'gates' AND p.origin IS NOT NULL))`)
    .get(plan, digest) as { id: number } | undefined
  return row?.id ?? null
}

export function ceoHead(db: Db, plan: number, digest: string): boolean {
  return db.prepare(`SELECT 1 FROM approvals WHERE subject_kind = 'plan' AND subject_id = ? AND subject_digest = ?
    AND decision = 'approved' AND who = 'ceo'`).get(plan, digest) !== undefined
}

/**
 * What `hooks/pre-push` asks of a sha landing on `main`: was this head signed off? The clause is the
 * step-7 trigger's, word for word — the `ceo` row, or the gates' row on a plan that names an
 * origin. An external branch is held to the `ceo` row where it becomes a pull request, in
 * `sequencer/push.ts`, not here: `refusedPush` lets an unsigned branch reach our fork.
 */
export function headApproved(db: Db, sha: string): boolean {
  return db.prepare(`SELECT 1 FROM approvals a JOIN plans p ON p.id = a.subject_id
    WHERE a.subject_kind = 'plan' AND a.subject_digest = ? AND a.decision = 'approved'
      AND (a.who = 'ceo' OR (a.who = 'gates' AND p.origin IS NOT NULL))`)
    .get(headDigest(sha)) !== undefined
}

export function signedLatest(db: Db, plan: number, digest: string | null): number | null {
  const row: unknown = db.prepare(`SELECT a.id FROM deliverables d JOIN approvals a ON a.id = d.approval_id
    WHERE d.plan_id = ? AND d.state = 'approved'
      AND d.id = (SELECT max(id) FROM deliverables WHERE plan_id = d.plan_id)
      AND a.subject_kind = 'plan' AND a.subject_id = d.plan_id
      AND a.decision = 'approved' AND a.subject_digest = ?`).get(plan, digest)
  return row === undefined ? null : Signed.parse(row).id
}

export function targetSigned(db: Db, target: number, digest: string): boolean {
  const row: unknown = db.prepare("SELECT id FROM approvals WHERE subject_kind = 'target' AND subject_id = ? AND subject_digest = ? AND decision = 'approved'")
    .get(target, digest)
  if (row === undefined) return false
  Signed.parse(row)
  return true
}

/** The signer is the `signoff` event's actor: `approvals.who` is `ceo` on every target row, whoever signed. */
export function ceoSigned(db: Db, target: number, digest: string): boolean {
  return targetSigned(db, target, digest) && db.prepare(`SELECT 1 FROM events WHERE kind = 'signoff' AND actor = 'ceo'
    AND outcome = 'pass' AND pointer = ? AND message = ?`).get(`target:${String(target)}`, digest.slice(0, 12)) !== undefined
}

export function planSigned(db: Db, plan: number, digest: string): boolean {
  return db.prepare("SELECT 1 FROM approvals WHERE subject_kind = 'plan' AND subject_id = ? AND subject_digest = ? AND decision = 'approved'")
    .get(plan, digest) !== undefined
}

export function decisionsOf(db: Db, kind: SubjectKind, id: number, digest: string): string[] {
  return db.prepare('SELECT decision FROM approvals WHERE subject_kind = ? AND subject_id = ? AND subject_digest = ?')
    .pluck().all(kind, id, digest) as string[]
}

export function approvalsOf(db: Db, kind: SubjectKind): { decision: string; reason: string | null }[] {
  return db.prepare('SELECT decision, reason FROM approvals WHERE subject_kind = ? ORDER BY id')
    .all(kind) as { decision: string; reason: string | null }[]
}

export function signersOf(db: Db, kind: SubjectKind): { who: string; decision: string; subject_digest: string }[] {
  return db.prepare('SELECT who, decision, subject_digest FROM approvals WHERE subject_kind = ? ORDER BY id')
    .all(kind) as { who: string; decision: string; subject_digest: string }[]
}

export function gatesSigned(db: Db): number {
  return (db.prepare("SELECT count(*) AS n FROM approvals WHERE who = 'gates'").get() as { n: number }).n
}

const LANDS = 'refs/heads/main'

/**
 * The shas `hooks/pre-push` refuses, off git's `<local ref> <local sha> <remote ref> <remote sha>`
 * lines: an unsigned one landing on `main`. A branch on our own fork is the machine's workspace --
 * step 6 puts one there for the fork's CI to judge, while nothing is signed yet -- and the pull
 * request opened off that branch is held to the signed row by `sequencer/push.ts`.
 */
export function refusedPush(db: Db, stdin: string): string[] {
  return stdin.split('\n').map((line) => line.split(' '))
    .filter((fields) => fields[2] === LANDS)
    .map((fields) => fields[1] ?? '')
    .filter((sha) => !/^0{40,}$/.test(sha) && !headApproved(db, sha))
}
