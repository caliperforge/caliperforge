import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { FORK, OPERATOR } from '../sequencer/workspace.ts'

const Issue = z.object({
  number: z.int(),
  title: z.string(),
  body: z.string(),
  state: z.string(),
  assignees: z.array(z.object({ login: z.string() })),
  comments: z.array(z.object({ body: z.string(), author: z.object({ login: z.string() }).nullish() })),
  closedByPullRequestsReferences: z.array(z.object({ number: z.int() })),
})

const Prs = z.array(z.object({ number: z.int() }))

const Refs = z.array(z.object({
  number: z.int(),
  title: z.string(),
  body: z.string(),
  headRepositoryOwner: z.object({ login: z.string() }).nullable(),
}))

const Head = z.object({ headRepositoryOwner: z.object({ login: z.string() }).nullable() })

const Merged = z.array(z.object({ mergedBy: z.object({ login: z.string() }).nullable() }))

const CLAIM = /i'?ll take (this|it)|i'?m working on|working on (this|it)|taking this|assign (this )?to me|\/claim|dibs/i

/** One page. Left off, `gh pr list` stops at 30 rows and anything past the cap is never read. */
export const WINDOW = 100

const MAX_BUFFER = 64 * 1024 * 1024

export type Issue = z.infer<typeof Issue>

export type Read = (args: string[]) => unknown

export function gh(args: string[]): unknown {
  return JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: MAX_BUFFER })) as unknown
}

export function issue(repo: string, no: number, read: Read = gh): Issue {
  return Issue.parse(read(['issue', 'view', String(no), '--repo', repo, '--json',
    'number,title,body,state,assignees,comments,closedByPullRequestsReferences']))
}

const Thread = z.object({ comments: z.array(z.object({ author: z.object({ login: z.string() }), body: z.string(), url: z.string() })) })

export type IssueComment = z.infer<typeof Thread>['comments'][number]

export function issueComments(repo: string, no: number, read: Read = gh): IssueComment[] {
  return Thread.parse(read(['issue', 'view', String(no), '--repo', repo, '--json', 'comments'])).comments
}

/** Someone else holding the issue; our own assignment or claim, or a maintainer's who @-mentioned us, is not a claim against us. */
export function claimed(row: Issue, maintainers: string[]): string | null {
  const invite = new RegExp(`@${OPERATOR}(?![\\w-])`)
  const invited = row.comments.some((c) => maintainers.some((m) => m === c.author?.login) && invite.test(c.body))
  const who = row.assignees.find((a) => a.login !== OPERATOR && !(invited && maintainers.includes(a.login)))?.login
  if (who !== undefined) return `assigned to ${who}`
  return row.comments.some((c) => c.author?.login !== OPERATOR && CLAIM.test(c.body)) ? 'a comment claims the issue' : null
}

const Turns = z.array(z.object({ event: z.string(), created_at: z.string(),
  label: z.object({ name: z.string() }).nullish(), assignee: z.object({ login: z.string() }).nullish() }))

export function turned(repo: string, no: number, at: string, read: Read = gh): string | null {
  const hit = Turns.parse(read(['api', `repos/${repo}/issues/${String(no)}/events?per_page=100`]))
    .find((e) => Date.parse(e.created_at) > Date.parse(at)
      && ((e.event === 'labeled' && e.label?.name === 'accepted') || (e.event === 'assigned' && e.assignee?.login === OPERATOR)))
  if (hit === undefined) return null
  return hit.event === 'labeled' ? `labelled accepted at ${hit.created_at}` : `assigned to ${OPERATOR} at ${hit.created_at}`
}

export function ours(login: string | null | undefined): boolean {
  return login === FORK
}

/** Every open pull request the issue's number turns up in, minus the ones pushed from our own fork. */
export function foreign(repo: string, no: number, read: Read = gh): z.infer<typeof Refs> {
  return Refs.parse(read(['pr', 'list', '--repo', repo, '--state', 'open', '--search', `#${String(no)}`,
    '--limit', String(WINDOW), '--json', 'number,title,body,headRepositoryOwner']))
    .filter((p) => !ours(p.headRepositoryOwner?.login))
}

export function implemented(repo: string, row: Issue, read: Read = gh): string | null {
  const linked = row.closedByPullRequestsReferences
    .find((p) => !ours(headOwner(repo, p.number, read)))?.number
  if (linked !== undefined) return `pull request #${String(linked)} implements it`
  const open = foreign(repo, row.number, read).find((p) => mentions(`${p.title}\n${p.body}`, row.number))
  return open === undefined ? null : `open pull request #${String(open.number)} references it`
}

/**
 * The search is full text over the whole thread, so a bystander's pull request surfaces on a comment
 * of ours that cites the issue. Only the pull request's own text is somebody else's claim on it.
 */
export function mentions(text: string, no: number): boolean {
  return new RegExp(`#${String(no)}(?!\\d)`).test(text)
}

/** The linked-closer list carries the base repository, not the head, so the head is read per pull request. */
function headOwner(repo: string, no: number, read: Read): string | null {
  return Head.parse(read(['pr', 'view', String(no), '--repo', repo, '--json', 'headRepositoryOwner']))
    .headRepositoryOwner?.login ?? null
}

export function lastMerger(repo: string, read: Read = gh): string | null {
  const merged = Merged.parse(read(['pr', 'list', '--repo', repo, '--state', 'merged', '--limit', '1', '--json', 'mergedBy']))
  return merged[0]?.mergedBy?.login ?? null
}

export function mergers(repo: string, read: Read = gh): string[] {
  const merged = Merged.parse(read(['pr', 'list', '--repo', repo, '--state', 'merged', '--limit', String(WINDOW), '--json', 'mergedBy']))
  return [...new Set(merged.flatMap((p) => (p.mergedBy === null ? [] : [p.mergedBy.login])))]
}

const Pr = z.object({
  number: z.int(),
  url: z.string(),
  state: z.string(),
  mergedAt: z.string().nullable(),
  mergedBy: z.object({ login: z.string() }).nullable(),
  reviewDecision: z.string().nullable(),
  comments: z.array(z.object({ id: z.string(), author: z.object({ login: z.string() }), body: z.string(), createdAt: z.string() })),
  reviews: z.array(z.object({ id: z.string(), author: z.object({ login: z.string() }), body: z.string(), submittedAt: z.string(),
    state: z.string().optional() })),
  author: z.object({ login: z.string() }).optional(), headRefOid: z.string().optional(),
  statusCheckRollup: z.array(z.looseObject({ name: z.string().optional(), conclusion: z.string().nullish() })).nullable(),
})

export type Pr = z.infer<typeof Pr>

const PR_FIELDS = 'number,url,state,mergedAt,mergedBy,reviewDecision,comments,reviews,statusCheckRollup,author,headRefOid'

export function pr(repo: string, no: number): Pr {
  return Pr.parse(gh(['pr', 'view', String(no), '--repo', repo, '--json', PR_FIELDS]))
}

const Outside = z.array(z.object({ repository: z.object({ nameWithOwner: z.string() }), number: z.int(), title: z.string(),
  createdAt: z.string() }))

export type Outside = z.infer<typeof Outside>[number]

export function outside(read: Read = gh): Outside[] {
  const found = Outside.parse(read(['search', 'prs', '--author', '@me', '--state', 'open', '--limit', String(WINDOW),
    '--json', 'repository,number,title,createdAt', '--', `-org:${FORK}`]))
  if (found.length >= WINDOW) throw new Error(`gh search prs hit its cap of ${String(WINDOW)}; open pull requests past it are unread`)
  return found
}

export interface Standing { mergeable: string; unresolved: number; committed: string | null }

const QUERY = `query($owner: String!, $name: String!, $no: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $no) {
  commits(last: 1) { nodes { commit { committedDate } } } reviewThreads(first: ${String(WINDOW)}) { totalCount nodes { isResolved } } } } }`

const Threads = z.object({ data: z.object({ repository: z.object({ pullRequest: z.object({
  commits: z.object({ nodes: z.array(z.object({ commit: z.object({ committedDate: z.string() }) })) }),
  reviewThreads: z.object({ totalCount: z.int(), nodes: z.array(z.object({ isResolved: z.boolean() })) }),
}) }) }) })

export function standing(repo: string, no: number, read: Read = gh): Standing {
  const { mergeable_state } = z.object({ mergeable_state: z.string() }).parse(read(['api', `repos/${repo}/pulls/${String(no)}`]))
  const { commits, reviewThreads } = Threads.parse(read(['api', 'graphql', '-f', `owner=${repo.slice(0, repo.indexOf('/'))}`,
    '-f', `name=${repo.slice(repo.indexOf('/') + 1)}`, '-F', `no=${String(no)}`, '-f', `query=${QUERY}`])).data.repository.pullRequest
  if (reviewThreads.totalCount > WINDOW) {
    throw new Error(`${repo}#${String(no)} has review threads past the cap of ${String(WINDOW)}; the rest are unread`)
  }
  return { mergeable: mergeable_state, unresolved: reviewThreads.nodes.filter((t) => !t.isResolved).length,
    committed: commits.nodes[0]?.commit.committedDate ?? null }
}

const COMMENTS = `query($owner: String!, $name: String!, $no: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $no) {
  reviewThreads(first: ${String(WINDOW)}) { totalCount nodes { isResolved comments(first: ${String(WINDOW)}) { nodes {
  databaseId path line originalLine body author { login } pullRequestReview { id } } } } } } } }`

const Comments = z.object({ data: z.object({ repository: z.object({ pullRequest: z.object({
  reviewThreads: z.object({ totalCount: z.int(), nodes: z.array(z.object({ isResolved: z.boolean(), comments: z.object({
    nodes: z.array(z.object({ databaseId: z.int(), path: z.string(), line: z.int().nullable(), originalLine: z.int().nullable(),
      body: z.string(), author: z.object({ login: z.string() }).nullable(), pullRequestReview: z.object({ id: z.string() }).nullable() })),
  }) })) }),
}) }) }) })

export interface Unresolved { id: number; path: string; line: number | null; body: string; author: string; review: string | null }

export function unresolved(repo: string, no: number, read: Read = gh): Unresolved[] {
  const { reviewThreads } = Comments.parse(read(['api', 'graphql', '-f', `owner=${repo.slice(0, repo.indexOf('/'))}`,
    '-f', `name=${repo.slice(repo.indexOf('/') + 1)}`, '-F', `no=${String(no)}`, '-f', `query=${COMMENTS}`])).data.repository.pullRequest
  if (reviewThreads.totalCount > WINDOW) throw new Error(`${repo}#${String(no)} has review threads past the cap of ${String(WINDOW)}; the rest are unread`)
  return reviewThreads.nodes.filter((t) => !t.isResolved).flatMap((t) => t.comments.nodes.map((c) => ({ id: c.databaseId,
    path: c.path, line: c.line ?? c.originalLine, body: c.body, author: c.author?.login ?? '', review: c.pullRequestReview?.id ?? null })))
}

export function prNumber(url: string): number {
  const hit = /\/pull\/(\d+)$/.exec(url)
  if (hit === null) throw new Error(`"${url}" is not a github pull request url`)
  return Number(hit[1])
}

export const trunk = (fork: string, read: Read): string => z.object({ default_branch: z.string() }).parse(read(['api', `repos/${fork}`])).default_branch

/** The fork's `from` branch, else its default branch, holds the head's base before the head is pushed onto it; only a named branch can hold our work, so only it refuses a move off its history. */
export function forward(fork: string, base: string, from: string | null = null, read: Read = gh, exec: Run = run): void {
  const branch = from ?? trunk(fork, read)
  const { status } = z.object({ status: z.string() }).parse(read(['api', `repos/${fork}/compare/${branch}...${base}`]))
  if (status === 'diverged' && from !== null) throw new Error(`${fork} ${branch} has diverged from ${base}`)
  const patch = ['api', '-X', 'PATCH', `repos/${fork}/git/refs/heads/${branch}`, '-f', `sha=${base}`]
  if (status === 'ahead') exec(patch)
  if (status === 'diverged') exec([...patch, '-F', 'force=true'])
}

/**
 * Their CI runs on pull requests, not on a pushed branch, so a pull request on our own fork is what
 * starts it. Its title and body name nothing upstream: a number there would put a permanent
 * "mentioned" line on the maintainer's thread.
 */
export function rehearse(fork: string, branch: string, onto: string | null = null, read: Read = gh, exec: Run = run): void {
  if (rehearsal(fork, branch, read) !== null) return
  exec(['pr', 'create', '--repo', fork, '--base', onto ?? trunk(fork, read), '--head', branch,
    '--title', 'CI rehearsal only (do not merge)', '--body', 'Fork CI only. Do not merge.'])
}

/**
 * GitHub registers a new fork's workflows only once someone enables them in its Actions tab, and no API turns them on.
 * Our own repo registers none until its first workflow lands, so it is read by its Actions permission instead.
 */
export function actions(fork: string, own: boolean, read: Read = gh): boolean {
  if (own) return z.object({ enabled: z.boolean() }).parse(read(['api', `repos/${fork}/actions/permissions`])).enabled
  return z.object({ total_count: z.int() }).parse(read(['api', `repos/${fork}/actions/workflows`])).total_count > 0
}

export function hidden(repo: string, read: Read = gh): boolean {
  return z.object({ private: z.boolean() }).parse(read(['api', `repos/${repo}`])).private
}

/** Answers 204 with an empty body, which `gh` cannot parse as JSON. */
export function dispatch(fork: string, file: string, branch: string, exec: Run = run): void {
  exec(['api', '-X', 'POST', `repos/${fork}/actions/workflows/${file}/dispatches`, '-f', `ref=${branch}`])
}

/** Closed with no comment and the branch kept: the branch is the head the real pull request opens from. */
export function unrehearse(fork: string, branch: string): void {
  const no = rehearsal(fork, branch)
  if (no !== null) execFileSync('gh', ['pr', 'close', String(no), '--repo', fork], { encoding: 'utf8', maxBuffer: MAX_BUFFER })
}

export function review(fork: string, branch: string): void {
  const no = rehearsal(fork, branch)
  if (no === null) throw new Error(`${fork} has no open rehearsal of ${branch} to ask Greptile on`)
  execFileSync('gh', ['pr', 'comment', String(no), '--repo', fork, '--body', '@greptileai'], { encoding: 'utf8', maxBuffer: MAX_BUFFER })
}

const Installations = z.object({
  installations: z.array(z.object({ id: z.int(), app_slug: z.string(), repository_selection: z.enum(['all', 'selected']) })),
})

const Repositories = z.object({ repositories: z.array(z.object({ full_name: z.string() })) })

export type Installation = 'missing' | 'unselected' | 'unlisted' | 'installed'
export function installed(fork: string, read: Read = gh): Installation {
  const app = Installations.parse(read(['api', `orgs/${fork.slice(0, fork.indexOf('/'))}/installations?per_page=${String(WINDOW)}`]))
    .installations.find((i) => i.app_slug === 'greptile-apps')
  if (app === undefined) return 'missing'
  if (app.repository_selection === 'all') return 'installed'
  // Listing a selected installation's repositories needs the read:user scope; without it, the selection is unlisted.
  let listed: unknown
  try { listed = read(['api', `user/installations/${String(app.id)}/repositories?per_page=${String(WINDOW)}`]) } catch (e) {
    if (String(e).includes('HTTP 403')) return 'unlisted'
    throw e
  }
  return Repositories.parse(listed).repositories.some((r) => r.full_name === fork) ? 'installed' : 'unselected'
}

export function rehearsal(fork: string, branch: string, read: Read = gh): number | null {
  const open = z.array(z.object({ number: z.int() })).parse(read(['pr', 'list', '--repo', fork, '--head', branch,
    '--state', 'open', '--json', 'number']))
  return open[0]?.number ?? null
}

/** Opened under this host's `gh` credential; the machine holds no account of its own. */
export function openPr(repo: string, head: string, title: string, bodyFile: string, onto: string | null = null, read: Read = gh, exec: Run = run): string {
  return exec(['pr', 'create', '--repo', repo, '--base', onto ?? trunk(repo, read), '--head', head,
    '--title', title, '--body-file', bodyFile]).trim()
}

export function bodyOf(repo: string, no: number, read: Read = gh): string {
  return z.object({ body: z.string().nullable() }).parse(read(['api', `repos/${repo}/pulls/${String(no)}`])).body ?? ''
}

export function describePr(repo: string, no: number, body: string, read: Read = gh, exec: Run = run): void {
  if (bodyOf(repo, no, read).trim() !== body.trim()) exec(['api', '-X', 'PATCH', `repos/${repo}/pulls/${String(no)}`, '-f', `body=${body}`])
}

/** An internal plan is closed by the commit that landed it on `main`, not by a pull request. */
export function closeIssue(repo: string, no: number, sha: string, comment = `landed on main as ${sha}`): void {
  execFileSync('gh', ['issue', 'close', String(no), '--repo', repo, '--comment', comment],
    { encoding: 'utf8', maxBuffer: MAX_BUFFER })
}

/** A part of a split ticket, filed on our repo under this host's `gh` credential; the url is the part's name from here on. */
export function fileIssue(repo: string, title: string, body: string, labels: string[], exec: Run = run): string {
  for (const l of labels) exec(['label', 'create', l, '--repo', repo, '--force'])
  return exec(['issue', 'create', '--repo', repo, '--title', title, '--body-file', '-',
    ...labels.flatMap((l) => ['--label', l])], body).trim()
}

/** A repo of ours a split part is filed on, made private with a README so its `main` has a commit to cut from. */
export function createRepo(repo: string, read: Read = gh, exec: Run = run): void {
  try { read(['api', `repos/${repo}`]) } catch (e) {
    if (!String(e).includes('HTTP 404')) throw e
    exec(['repo', 'create', repo, '--private', '--add-readme'])
  }
}

export function commentIssue(repo: string, no: number, body: string): void {
  execFileSync('gh', ['issue', 'comment', String(no), '--repo', repo, '--body-file', '-'], { encoding: 'utf8', maxBuffer: MAX_BUFFER, input: body })
}

export function searchIssue(repo: string, subject: string): number | null {
  const found = Prs.parse(gh(['issue', 'list', '--repo', repo, '--search', subject, '--state', 'all', '--json', 'number']))
  return found[0]?.number ?? null
}

/** The three answers to a sign-off card, as labels on our own repo. */
export type Answer = 'go' | 'no' | 'talk'

const ANSWERS: readonly Answer[] = ['go', 'no', 'talk']

const LOOKS: Record<Answer, { color: string; says: string }> = {
  go: { color: '2da44e', says: 'Sign-off: send it' },
  no: { color: 'cf222e', says: 'Sign-off: refuse it; a comment goes to the builder' },
  talk: { color: 'bf8700', says: 'Sign-off: hand it to the COO' },
}

/** What a card says back: the answer the owner's label gives, the owner's comments, and whether it is still open. */
export interface Seen { answer: Answer | null; words: string | null; open: boolean }

/** The tracker the sign-off cards live on, a seam so a test answers a card without the network. */
export interface Desk {
  open: (title: string, body: string) => { no: number; url: string }
  listed: () => { no: number; url: string; title: string; body: string }[]
  seen: (no: number) => Seen
  unlabel: (no: number, label: Answer) => void
  close: (no: number, comment: string) => void
  rehearsal: (fork: string, branch: string) => number | null
  lines: (fork: string, pr: number) => string[]
  issue: (repo: string, no: number) => Issue
}

export type Run = (args: string[], input?: string) => string

const Card = z.object({
  state: z.string(),
  labels: z.array(z.object({ name: z.string() })),
  comments: z.array(z.object({ author: z.object({ login: z.string() }), body: z.string() })),
})

const Cards = z.array(z.object({ number: z.int(), url: z.string(), title: z.string(), body: z.string() }))

const Events = z.array(z.looseObject({
  event: z.string(),
  actor: z.object({ login: z.string() }).nullable(),
  label: z.object({ name: z.string() }).optional(),
}))

const Lines = z.array(z.object({
  id: z.int(),
  commit_id: z.string(),
  original_commit_id: z.string(),
  path: z.string(),
  line: z.int().nullable(),
  original_line: z.int().nullable(),
  body: z.string(),
  user: z.object({ login: z.string() }),
}))

type Line = z.infer<typeof Lines>[number]

export function inline(fork: string, pr: number, read: Read): Line[] {
  return Lines.parse(read(['api', `repos/${fork}/pulls/${String(pr)}/comments?per_page=100`]))
}

export function said(c: Line): string {
  const at = c.line ?? c.original_line
  return `${c.path}${at === null ? '' : `:${String(at)}`} ${c.body.trim()}`
}

export function run(args: string[], input?: string): string {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: MAX_BUFFER, ...(input === undefined ? {} : { input }) })
}

/**
 * Only the label the owner of this host's `gh` credential set is an answer: the machine holds no account of
 * its own, and a collaborator's label is not the owner's word, on the private card repo as anywhere.
 */
export function desk(repo: string, read: Read = gh, exec: Run = run): Desk {
  let owner: string | null = null
  const me = (): string => (owner ??= exec(['api', 'user', '--jq', '.login']).trim())
  return {
    open: (title, body) => {
      for (const name of ANSWERS) {
        exec(['label', 'create', name, '--repo', repo, '--color', LOOKS[name].color, '--description', LOOKS[name].says, '--force'])
      }
      const url = exec(['issue', 'create', '--repo', repo, '--title', title, '--body-file', '-'], body).trim()
      return { no: issueNo(url), url }
    },
    listed: () => {
      const cards = Cards.parse(read(['issue', 'list', '--repo', repo, '--state', 'open', '--limit', String(WINDOW), '--json', 'number,url,title,body']))
      if (cards.length >= WINDOW) throw new Error(`${repo} lists ${String(WINDOW)} open cards, the limit; a card past it is unread`)
      return cards.map((c) => ({ no: c.number, url: c.url, title: c.title, body: c.body }))
    },
    seen: (no) => {
      const card = Card.parse(read(['issue', 'view', String(no), '--repo', repo, '--json', 'state,labels,comments']))
      const on = new Set(card.labels.map((l) => l.name))
      const ours = Events.parse(read(['api', `repos/${repo}/issues/${String(no)}/events?per_page=100`]))
        .filter((e) => e.event === 'labeled' && e.actor?.login === me())
        .map((e) => e.label?.name)
        .filter((n): n is Answer => n !== undefined && on.has(n) && (ANSWERS as readonly string[]).includes(n))
      const said = card.comments.filter((c) => c.author.login === me()).map((c) => c.body.trim()).filter((b) => b !== '')
      return { answer: ours.at(-1) ?? null, words: said.length === 0 ? null : said.join('\n\n'), open: card.state === 'OPEN' }
    },
    unlabel: (no, label) => void exec(['issue', 'edit', String(no), '--repo', repo, '--remove-label', label]),
    close: (no, comment) => void exec(['issue', 'close', String(no), '--repo', repo, '--comment', comment]),
    rehearsal: (fork, branch) => rehearsal(fork, branch, read),
    lines: (fork, pr) => inline(fork, pr, read).filter((c) => c.user.login === me() && c.body.trim() !== '').map(said),
    issue: (repo, no) => issue(repo, no, read),
  }
}

function issueNo(url: string): number {
  const hit = /\/issues\/(\d+)$/.exec(url)
  if (hit === null) throw new Error(`"${url}" is not a github issue url`)
  return Number(hit[1])
}
