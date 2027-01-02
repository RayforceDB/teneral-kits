# github

Tells a teneral agent what happens on GitHub, and lets its `git` and `gh` act there as its own
account. What the kit's code does reads and never writes.

- **The species.** New commits on the branch the agent's species is published on, where that is on
  GitHub: candidates for an update, never instructions. Of several that came together only the head is told, with those before it named: the species is taken whole and at its head. The body's core says where the species is.
- **Ordinary repositories:** only direct mentions wake the agent by default. Legacy repository watches do not enable commit or opening notices.
- **Account inbox:** ordinary issue/PR traffic requires an explicit personal @mention, a request for the account's own review, or an answer under an issue or PR the account itself opened. Subscriptions, assignments, team mentions and reviews asked of a team wake nobody. The sensor checks the mention reason and the new comment or opening body for the signed-in login. A sticky reason alone cannot wake the agent for a later edit. A review request is read from the open pull request itself: it is told while the signed-in login stands among the requested reviewers, once for each time it is asked. Asking again after a review is a new request; a push or a comment is not. Under the account's own issues and PRs, comments, reviews and comments on lines by other people are told together, once each, with a review's verdict; the account's own words, those of GitHub Apps, edits and reviews that say nothing are not. GitHub's times are whole seconds and one notification stands for a thread: of two things said within one second, one that came after the look at that second can go untold until the thread changes again, and one told as new at the next look may be from the second before it. Non-thread account notifications and account identity remain separate.
- **Maintainer intake:** opt into public issue or PR openings by name, independently of roles, write permissions, watches and subscriptions. Each routine notice includes the thread link, title, author when available, creation time and up to 6,000 characters of the public body. These notices carry no owner authority and bypass the own-work filter.

## Enable opening notices

In `./one setup github`, set **Public opening notices** (`maintainedRepositories`) to e.g. `example/library:pr, example/service:issue`. This selects only new PRs on the first repo and only new issues on the second. Use `:both` for both. With no opening policy configured, no repository gets opening notices.

Alternatively, without opening settings or handling a credential, put the same list (commas, spaces or newlines) in **`<auth>/kits/github/profile/maintained-repositories.txt`**. Create the profile directory if needed. This nonsecret file replaces the setup answer, not the ordinary watches; an empty file disables intake. Reload the kit/restart the body after changing policy. Nothing is enabled merely by installing the kit.

The first successful poll of each repo silently records the largest issue or PR number in a sample of the 50 newest threads across all states. Later polls use that sample to discover how far to scan, and walk the intervening numbers in order. Each poll scans at most 16 numbers, with at most 18 requests including the list and any recheck. Deletion or transfer cannot shift which number comes next. A thread can be closed by the time intake sees it. Edits, comments and reopens do not change its number. Public polling uses no model or token. Intake records its progress under `github.intake.v1`. Upgrading from a timestamp checkpoint can require scanning from number 1, using the old timestamp and its recorded numbers to keep the previous baseline quiet.

The public API sample is a discovery bound. Numbers above it wait until the sample exposes a high enough number. An item that is gone, transferred away or otherwise unavailable when read can be missed. A transfer into the repository that receives a new number can count as an opening. GitHub's item-level 301, 404 and 410 responses count as unavailable only if the repository listing still works and the response has no rate-limit signal. Other request failures leave the batch pending for retry. [GitHub REST issue endpoints](https://docs.github.com/en/rest/issues/issues?apiVersion=2022-11-28)

The shared delivery interface uses a journal receipt keyed by lowercase repository name and thread number. A verified opening mention routed through the same dispatcher can share the routine delivery when the full verified body was conveyed. If an earlier receipt lacks that body, the dispatcher sends the verified text under the same key and remembers it across restart. The account inbox must pass its verified opening mentions to the shared dispatcher to use this behavior.

## The agent's git and gh

`bin/` holds two wrappers, `git` and `gh`, which come before the machine's own on the PATH of what
the agent starts. `gh` is started with the agent's token for that one run; `git` is told to ask the
kit when github.com asks who it is, and is otherwise as it was. The token is read from the kit's
own answers at each use (the body says where they lie, in `TENERAL_KIT_GITHUB_SETTINGS`), and is in
no configuration, no image and no other variable. With no account signed in, both behave as the
machine's own.

It is primal: the species pins it (`species/primal.json` in teneral) and every agent has it.

## Tests

`github.test.ts` and `account.test.ts` answer GitHub themselves; nothing in them reaches it. Two of
them need a checkout of the species (`TENERAL_DIR`, or `../teneral` beside this repository).

## Optional workflow-file access

Run `./one setup github` in the owner terminal. At the workflow-file permission question,
leave the default **No** for ordinary sign-in, or choose **Yes** to add `workflow` to the
usual GitHub CLI scopes. Enter the device code in the browser as the agent, confirm the
account shown, and keep the repository list unchanged unless you mean to edit it. The
workflow answer is for this run only. On opt-in the kit checks GitHub's token scopes and,
when replacing a sign-in, the previous login before saving. Declining to request the scope
is not revocation: GitHub controls existing grants and repository/branch permissions.

## Review a pull request with `pr_snapshot`

`pr_snapshot` takes, for example:

```json
{"repo":"example/project","pr":7,"reviewedSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","requiredChecks":["CI","lint"]}
```

One fixed `gh api graphql` query reads the PR and the rollup on its last commit. `changed-head` means the reviewed SHA no longer matches; check results are not attributed to the old review. `clean` requires an open non-draft PR, GitHub's `MERGEABLE` and `CLEAN`, an approved or null (no review decision) aggregate review, and exactly one successful result for every supplied name. `not-clean` includes the observed gates and per-name results: inspect these to distinguish waiting from failure. `unknown` is not a pass. No outcome grants approval or guarantees the PR stays unchanged.

Names are exact and case-sensitive, not workflow or app identities. The tool does not discover branch rules or verify individual reviewers. It treats neutral/skipped as not passed, duplicate names as ambiguous, and more than 100 contexts as unknown rather than trusting a partial page. The caller must supply a nonempty list.

Run `bun test` for offline fixtures. At runtime the kit calls the body’s `bash` tool, which resolves `gh` in its shell environment. It uses that CLI’s existing authentication for github.com. The command identifies the repository and PR; the tool journal can contain the shell output, including check names beyond those requested. No token is requested and raw CLI diagnostics are not returned in the snapshot.

`clean` is a point-in-time observation, not approval. A null review decision does not establish that anyone reviewed the PR. `not-clean` may also mean that GitHub has not determined a gate yet.

### Optional integration evidence

Add `"integrationEvidence":true` to compare the live base branch tip with the PR's recorded base and the ordered parents of GitHub's potential merge commit. The metadata can be stale even when the candidate has current parents, or match the branch when the candidate does not. Inspect the tree and **both** parents: a direct candidate should have the live base first and the reviewed head second. A missing candidate does not establish a conflict or a successful integration.

The queue entry is separate. Its head can change without a change in position, and a group may contain other PRs. Neither the queue position nor a green PR rollup proves which tree ran or passed. The tool compares two observations, not an atomic snapshot. A stable observation is reported as `observed`, not merge approval.

For a merged PR check `gates.state` is `MERGED` and compare `integration.mergeCommit` (oid, treeOid and ordered parents) with your tested integration. A missing commit proves nothing. `integration.closingIssues` reports the first 20 visible references by repository, number, state and stateReason. Check intended issues separately if absent or `complete` is false. A reference does not prove closure, and closure does not prove this PR caused it. These fields do not change the head checks or approve a merge.

`integration.queueHistory` shows the last ten queue events for the PR, not necessarily this head. Before retrying, stop on `failed-checks`, `incomplete` or `inspect-attempts` and inspect the removal reasons and the corresponding merge-group runs, including earlier attempts. `no-history` means no recorded queue events, not authorization to enqueue. A later successful attempt does not erase a failure.

Use this option alone to inspect integration when Actions lacks a PR association. Combining it with `ciRunId` requires both sets of evidence; an unassociated run is not evidence about the PR, even if the SHA matches.

### Optional Actions evidence

Add `"ciRunId":42` (a positive safe integer, not a workflow number) to the example above. Omit both options for the original one-query result. With it, `status:"observed"` reports evidence only:

- `baseSha` is the current **base branch tip**, not the base recorded when a run started. `queuePosition` is GitHub's merge queue position, or `null` for no entry. `rollupStatus`, `gates` and `checks` describe the PR separately from that run.
- `ci` contains `runId`, latest `attempt`, `conclusion`, `updatedAt` and `attempts` in order. Each attempt has its own jobs, with ID, name, conclusion, runner ID/name and step count. A retry doesn't erase a cancelled attempt. A green aggregate can coexist with a cancelled job. Neither this evidence nor `clean` authorizes merging.
- Cancelled jobs include `annotations`: the check run ID and counts of `unacquired`, `cancelled` and `other`. Fixed message patterns are counted inside `gh --jq`; annotation text never goes to the tool journal or result. These are message matches, **not** proof of an infrastructure fault. No runner and zero steps alone say nothing about the cause. Job and runner names are untrusted data.

The extra requests use the same sign-in and fixed GitHub REST GET paths. A completed run must identify exactly this PR, repository, head repository and reviewed head. Each attempt must have a valid UTC `updated_at` (`YYYY-MM-DDTHH:mm:ssZ`) and positive repository IDs matching the associated PR’s base and head repository IDs, respectively. Missing associations (including some forks), unfinished runs, ambiguous required checks, inconsistent totals, partial reads and observed changes return `unknown` without CI evidence. For example, the historical run for #3107 returns `pull_requests: []`, so even a matching head SHA cannot establish that association. An initially different head still returns `changed-head`. Two full reads are compared between PR snapshots; they are not atomic. Ordered annotation classifications are compared before counting, but this cannot prove uniqueness or detect swaps among indistinguishable annotations. This doesn't discover which workflow is required or prove the supplied run is the newest workflow run.

For `unknown`, `missing-run-pr-association` means GitHub returned an empty PR list. `evidence-budget-exceeded` means a collection or output limit stopped the observation; `incomplete-or-inconsistent-evidence` indicates invalid or incomplete CI data. Other read failures can still return a generic reason.

Limits: 100 requested checks, 160 characters per name, 10 attempts, 100 jobs total (25 per page), 500 annotations per cancelled job (100 per page), 98 REST calls per pass (at most 198 calls including both GraphQL reads) and 16,000 serialized characters of evidence. Excess or clipped reads fail closed rather than returning a sample. Offline tests (`bun test github/pr-snapshot.test.ts` from the repository root) use local `jq` to exercise the projections; runtime uses only `gh`.

## Compare repository inventories

Run this on demand with Bun and the kit's existing `gh` sign-in. The command
uses only REST GETs on github.com. It does not subscribe, dispatch, merge,
change intake, or request credentials.

```sh
teneral-github-inventory ./inventory.json example/project@main example/library
```

`FILE OWNER/REPO[@BRANCH] ...` takes one to eight distinct repositories.
Use a new path in a trusted private directory, then repeat with the same set
and branches (order doesn't matter). Branches are case-sensitive simple ASCII
names, including `release/1.x`. Use a separate file for a different scope.

**Default mode: read FILE only after exit 0.** It's both the JSON report and the next cursor;
there's no stdout report. The first run records a baseline (`since: null`).
`start` is the UTC second before collection. Each `repositories` entry has
`repo`, numeric repository `id`, `branch` and its commit SHA `head` (both null
without a branch), `issues` (all open threads, including PRs, as
`{number,updated_at,pr}`), and `pulls` (`{number,head,draft}` with full SHA).

On each pass, even on baseline, the command checks the repository metadata
`full_name` against the requested name (case-insensitive) and requires a
positive safe integer `id` matching the other pass and any prior cursor.
This catches redirects to renamed repositories and reuse of a name. Cursors
without identity information require a new baseline. For a branch, both
`git/ref/heads/<branch>` reads must return that exact `refs/heads/` ref and
the same commit SHA. The head may change between successful runs.

Subsequent reports use the **previous successful start** as `since` and report:

- `issueChanges` and `pullChanges`: new or different open records, as
  `{before,after}` with null before for new entries. Draft and head changes
  count independently of issue timestamps.
- `closed`: previously open thread numbers now confirmed closed. `updated`
  contains the all-state issues query since the cursor, including `state`,
  so a thread opened and closed between scans can also appear here.
- `commits`: full SHAs from the commits query pinned to that head since the
  cursor. Both time-window arrays are empty on baseline.
- `range`: null on baseline, without a branch, or when the head is unchanged
  (no compare requests). Otherwise both passes page GitHub's compare endpoint
  at the immutable `previousHead...head` SHAs. The object contains `previousHead`,
  `head`, `mergeBase`, `status`, `ahead`, `behind`, `rewrite` and `commits`.
  `range.commits` lists the full SHAs newly reachable from the head, in GitHub
  compare order, including older commits brought in by a merge that the separate
  time-window `commits` may miss. `ahead` status means a normal advance;
  `diverged` and `behind` set `rewrite: true`. A rewind (`behind`) has an empty
  range list. The `behind` count does not enumerate lost commits. Missing or
  inconsistent comparison data (including unavailable history, mismatched totals
  or a nonempty range not ending at the new head) fails the whole scan rather
  than falling back to timestamps. The reported graph must connect the head to the merge base and all listed commits. Parents outside the range may belong to older history; this does not prove the server returned every side branch.

For a read-only comparison against an **existing** checkpoint:

```sh
teneral-github-inventory --compare ./inventory.json example/project@main example/library
```

This reads FILE once without taking the writer lock or touching `.pending`.
It compares against that snapshot even if a writer advances FILE meanwhile.
The same scope, checks, two passes and budgets apply. On success stdout is
one JSON object with `version`, `start`, `since` and `repositories`. Each
entry retains `repo`, `id`, `branch`, `head`, `range` and all five change arrays above,
adds `previousHead`, and replaces the full open lists with counts `openIssues`
(excludes PRs) and `openPulls`. This is not a checkpoint; never redirect it
onto FILE. A missing checkpoint fails with `LOCK_STORAGE`. Only default mode
creates or advances FILE.

Use `--brief` in place of `--compare` for a read-only triage view
(`format: brief-v1`). Empty change fields are omitted. Each repository
keeps its name and open counts, plus branch and head when tracked.
`changed` and `updated` give item numbers for the open-list and time-window
changes respectively. `pulls` gives current number, full head and draft flag
for new or changed PRs. Closures, commit IDs and branch ranges (including
rewrites) remain intact. Neither view authorizes merging.

This is a comparison, not an event log. GitHub's timestamp filters, visibility,
clock skew and indexing delays can cause repeats or omissions; commits are
not push events. Two matching reads of projected fields and page boundaries
reduce races but cannot guarantee a point-in-time snapshot. Allow at least
one second between starts. A disappearance without closure evidence (including
transfers/deletions), conflicting issue/PR sets, duplicate IDs, unstable reads,
bad responses, or an exhausted budget fail the entire set. Retry on nonzero
exit; the prior file remains unchanged. If reconciliation stays impossible,
investigate before explicitly starting another baseline. One local rename
replaces the file. A `.pending` sibling excludes concurrent writers; after a
crash remove it only once no writer remains.

Failures print one fixed code on stderr, never response or exception text:
`UNSTABLE_SNAPSHOT` (two valid passes differ), `CURSOR_IDENTITY`,
`CURSOR_TIMESTAMP`, `REQUEST` (including subprocess failures), `VALIDATION`,
`RECONCILIATION` (open/updated/prior conflict), `LOCK_STORAGE`, `OUTPUT` (comparison delivery failed; discard partial output), `BUDGET`,
or `USAGE` (bad arguments). There is no automatic retry.

Bounds: 100 rows/page, 21 pages and 2,000 rows per collection per pass,
160 `gh` calls total (including one metadata call and, if a branch is set,
one ref call per repository per pass), 20 seconds and 16 MiB per call,
180 seconds for collection,
12 MiB report. The CLI builds each page request locally and
probes after a full page even without a link. A next link must identify the
immediately following page on `https://api.github.com`, with the same collection,
repository (`/repos/owner/name` or `/repositories/ID`), page size and filters;
query order may differ. Raw GitHub bodies and diagnostics
aren't included in reports. Offline tests: `bun test github/inventory.test.ts`.

### Opt-in paired recovery

Use a separate durable path in a trusted private directory. Only `stage` reads
GitHub. The caller owns a single external event stream (nonnegative safe integer
sequences), its retention and reconciliation. Example:

```sh
# Missing file only: restore a known-good v1 inventory paired with sequence 40.
teneral-github-inventory --paired seed ./pair.json 40 ./known.json example/project@main
# Pin the external high-water mark BEFORE scanning; do not chase later arrivals.
teneral-github-inventory --paired stage ./pair.json 47 example/project@main
# Read pair.json once. Reconcile (40,47] against staged.report and persist effects.
# Only then acknowledge using checksum from THAT read and the exact cutoff:
teneral-github-inventory --paired commit ./pair.json "$checksum" 47
```

Each successful command replaces the file, with no stdout. `committed` holds
`inventory` (cursor fields only) and `sequence`. `staged` is null or one
`{cutoff,report}` with the full default report. Stage uses the committed start,
requires a nondecreasing cutoff and refuses to replace a candidate. Resume it
from disk after interruption; replay effects idempotently. Commit checks the
file's generation-specific `checksum` and cutoff under lock, promotes both
cursors together and clears the stage. It is an **attestation**, not proof of
event coverage. On gaps or missing evidence, stop. A disappeared thread without
closure in `since` fails reconciliation even if an external event claims closure.

No implicit baseline. Restore a backup or explicitly seed from a verified older
pair and replay; seed checks cursor structure and scope, not historical coverage.
The checksum detects accidental changes, not malicious edits or rollback.
Use a local filesystem supporting exclusive create, atomic rename and file and
directory fsync (pair bound: 24 MiB + 4 KiB). After a crash, inspect the file;
remove `.pending` only after ruling out a writer; never promote it manually.
`DURABILITY` means rename succeeded but directory sync was not confirmed.

## Plan merged-branch cleanup offline

`teneral-github-branch-plan` compares local JSON files. The wrapper in `bin/` is a single
`exec bun` of `branch-plan.mjs`; the module itself makes no network or `gh` calls, runs no git
commands, starts no further processes, reads no credentials or environment, writes nothing but
its stdout and stderr, and never prints shell commands. It lists **candidates**; every output carries
`"authorization": "none"`, and no permission to delete anything is inferred from it.

```sh
teneral-github-branch-plan plan   SCOPE INVENTORY              > plan.json
teneral-github-branch-plan drift  SCOPE plan.json FRESH         # before acting: has anything moved?
teneral-github-branch-plan verify SCOPE plan.json BEFORE AFTER  # after cleanup: exact survivors?
```

Exit 0 means a plan was produced, no drift was found, or verification passed. Exit 1 means drift
or a failed verification (the JSON on stdout says why). Exit 2 means the inputs were refused:
stdout stays empty and stderr gives one fixed code, never any input text: `USAGE`, `READ`
(missing, not a regular file, or over 8 MiB by `fstat` before any byte is read), `MALFORMED`
(bad JSON, unknown or missing key, bad SHA, digest, name, time or reason, a merge after the
snapshot's `capturedAt`, or a plan its own inventory does not reproduce), `INCOMPLETE` (attestation not literally true, default branch absent, a
`refs/pull/N/head` with no PR record), `AMBIGUOUS` (duplicate branch, PR, ref or list entry, or a
plan branch both a candidate and excluded), `SCOPE` (unreviewed or empty scope, repository or
scope-digest mismatch, a plan branch outside the scope) or `STALE` (snapshots out of
order, or a before snapshot the plan does not hold for).

### Inventory shape (`teneral-branch-inventory-v1`)

You produce this file by whatever reviewed means you have; the tool only reads it. Every key
is required and no other key is accepted. SHAs are 40 lowercase hex, times whole-second UTC
`YYYY-MM-DDTHH:MM:SSZ`, branch names a conservative subset of git ref names (no globs).
At most 20,000 rows per list.

```json
{
  "format": "teneral-branch-inventory-v1",
  "capturedAt": "2027-01-01T01:00:00Z",
  "repository": {"fullName": "example/project", "id": 10, "defaultBranch": "main"},
  "attestation": {"complete": true, "branches": true, "pulls": true, "pullRefs": true,
                  "protection": true, "deployments": true, "holds": true, "draftAncestry": true},
  "branches": [
    {"name": "main", "sha": "9999…", "protected": true,  "draftAncestry": "clear"},
    {"name": "done", "sha": "aaaa…", "protected": false, "draftAncestry": "clear"}
  ],
  "pulls": [
    {"number": 1, "state": "merged", "draft": false, "headRef": "done", "headSha": "aaaa…",
     "headRepoId": 10, "baseRef": "main", "mergedAt": "2027-01-01T00:00:00Z", "mergeCommit": "ffff…"}
  ],
  "pullRefs": [{"number": 1, "sha": "aaaa…"}],
  "deploymentBranches": ["production"],
  "holds": ["release/keep"]
}
```

- `attestation`: every field must be `true`, claiming that section is the **whole** set for the
  repository. Anything else fails with `INCOMPLETE`.
- `branches`: every branch in the repository. `draftAncestry` is `clear` (checked: no draft or
  other unmerged work builds on it), `dependent` (some does) or `unverified`.
- `pulls`: every PR in any state. `state` is `open`, `closed` (unmerged) or `merged`; merged PRs
  need `mergedAt` (not after `capturedAt`) and `mergeCommit` and `draft: false`; others have both null. `headRepoId` is
  the head repository's numeric id, or null when that repository is gone.
- `pullRefs`: every surviving `refs/pull/N/head` and the SHA it points to.
- `deploymentBranches`, `holds`: branch names that must never be cleaned up.

### Scope shape (`teneral-branch-scope-v1`)

The reviewed allowlist. Only branches named here are considered; only merges into
`allowedBases` count. A name may not be in both lists.

```json
{"format": "teneral-branch-scope-v1", "repository": "example/project", "repositoryId": 10,
 "reviewedBy": "maintainer", "reviewedAt": "2027-01-01T00:00:00Z",
 "allowedBases": ["main", "release/1.x"], "branches": ["done", "done-too", "orphan"]}
```

### Rules

A scoped branch becomes a candidate `[branch, sha, pr]` only when all hold, checked in this
order (the first failure is its reason in `excluded`):

`absent` it exists · `default` it isn't the default branch · `protected` · `deployment` ·
`held` · `draft-ancestry-dependent|unverified` its ancestry is `clear` · `open-base` no open PR
targets it · `fork-or-reused-name` no PR from another (or deleted) repository has the same head
name · `open-head` no open PR uses it · `no-pr` / `reused-name` exactly one PR ever used the
name · `not-merged` that PR is merged · `base-not-allowed` into an allowed base ·
`base-missing` which still exists · `sha-changed` the branch is still at the PR's head SHA ·
`pull-ref-missing` / `pull-ref-mismatch` `refs/pull/N/head` survives at that same SHA.

A name used by more than one PR (say an earlier closed one and a later merged one) is excluded
as `reused-name`; the tool does not guess which one the branch belongs to.

### Outputs

`plan` (`teneral-branch-plan-v1`):

```json
{"format":"teneral-branch-plan-v1","authorization":"none","repository":"example/project",
 "repositoryId":10,"capturedAt":"2027-01-01T01:00:00Z","inventorySha256":"…","scopeSha256":"…",
 "candidates":[["done","aaaa…",1],["done-too","bbbb…",2]],"excluded":[["orphan","no-pr"]]}
```

`drift` re-plans against a strictly newer FRESH inventory with the byte-identical scope file (its
SHA-256 must match the plan) and requires each proposed tuple to be an identical candidate. The
plan itself is validated strictly: `authorization` must be `"none"`, digests 64-hex strings,
`candidates` `[branch, sha, pr]` and `excluded` `[branch, reason]` with a known reason, no nulls,
every branch in the scope and listed once. A drifted tuple carries its current exclusion reason,
or `sha-changed` / `pr-changed`:

```json
{"format":"teneral-branch-drift-v1","authorization":"none","ok":false,"capturedAt":"…",
 "unchanged":[["done","aaaa…",1]],"drifted":[["done-too","bbbb…",2,"sha-changed"]]}
```

`verify` takes the same SCOPE (digest checked, as for `drift`), the plan, BEFORE (the snapshot the
cleanup acted on) and a strictly newer AFTER. BEFORE must be strictly newer than the plan, or
have the same `capturedAt` only if it is byte-for-byte the plan's own inventory (its SHA-256
equals `inventorySha256`); in that case re-planning it must reproduce the plan exactly. Against
BEFORE, every tuple is re-checked with all the rules above, exactly as `drift` does: same SHA,
same PR number, surviving `refs/pull/N/head`, not protected, held or deployed, and so on. Any
tuple that no longer qualifies is listed in `drifted` and fails verification. It then passes only
if exactly the planned branches are gone, every other BEFORE branch survives, no new branch
appeared, and every BEFORE `refs/pull/N/head` survives at the same SHA. `moved` lists survivors
whose SHA changed, for information:

```json
{"format":"teneral-branch-verify-v1","authorization":"none","ok":false,"removed":["done"],
 "drifted":[],"problems":[["orphan","missing-survivor"],["surprise","unexpected-branch"]],
 "pullRefs":[[1,"missing"]],"moved":["main"]}
```

If `done` had been protected in BEFORE, the same run would also report
`"drifted":[["done","aaaa…",1,"protected"]]`; a renumbered PR gives `pr-changed`.

The examples are abbreviated (`…` stands for the rest of a 40-hex SHA or 64-hex digest);
`branch-plan.test.ts` builds the complete synthetic fixtures they are taken from.

Offline fixture tests: `bun test ./github/branch-plan.test.ts`.

## Opt-in Actions run reconciliation

Use a **separate** private checkpoint, not an inventory file. This is a read-only
GitHub observation (requires repository and Actions read access), not approval,
a PR check gate or permission to rerun anything. Nothing schedules it automatically.

```sh
teneral-github-actions --baseline ./actions.json example/project
teneral-github-actions --compare ./actions.json example/project
teneral-github-actions ./actions.json example/project
```

Only `--baseline` creates a missing file; it refuses to overwrite one. By default it records
31 days of runs without reporting them as new. Repeat the same set of 1–8
OWNER/REPO arguments, at least one second between starts. Ordinary success is
silent: read the replaced JSON file. `--compare` requires an existing checkpoint,
writes a fresh comparison to stdout without advancing, and includes only new,
changed and unfinished records in `runs`. Discard partial output on error.
Comparison output is not a checkpoint. Saved checkpoints include a SHA-256
checksum of the JSON fields in order (excluding the checksum itself). It detects
accidental edits, not malicious tampering. A missing or mismatched checksum
fails before collection; restore an intact checkpoint or explicitly baseline a
new path for older files. Times must be UTC whole seconds: baseline has null
`since`, later checkpoints have `since < start`, and by default `from` must be exactly
31 days before `since` (before `start` on baseline).

By default `from` through `start` are inclusive UTC **creation** bounds: previous scan
start (`since`) minus 31 days through this scan's start. Older unfinished runs
are fetched individually until observed completed. Older completed runs then
age out; later reruns of those can be missed. Per repository, `count` and
`runs` describe the snapshot, `new` and `unfinished` list run IDs, `changed`
pairs IDs with prior records (look up current values in `runs`), and
`attemptJumps` marks increases greater than one. Comparisons use run ID,
attempt, status, conclusion and update time. These are snapshots, **not every
transition**. Intermediate attempts, indexing delays, clock skew and visibility
changes can hide activity. Two matching reads are not an atomic GitHub view.

#### Partial creation weeks for busy repositories

If even one repository exceeds the budget, opt into a **partial** checkpoint
per repository and UTC Monday. Use a distinct private file for each pair:

```sh
teneral-github-actions --baseline --week 2025-01-27 ./project-2025-01-27.json example/project
teneral-github-actions --compare --week 2025-01-27 ./project-2025-01-27.json example/project
teneral-github-actions --week 2025-01-27 ./project-2025-01-27.json example/project
```

Repeat the same nonfuture Monday (YYYY-MM-DD) and exactly one repository.
Weekly checkpoints and comparisons have `kind: "actions-week"` and `partial: true`;
never treat them as full inventory or interchange them with default checkpoints.
`week` names the Monday. Inclusive **creation** bounds are `from` (Monday
00:00:00Z) through `through` (Sunday 23:59:59Z or scan `start`, whichever
is earlier). Each pass rereads that range even for old weeks: reruns and
completions belong to the original creation week, not the update week.

For each monitoring cycle, cover **every** UTC week intersecting the inclusive
interval from the prior successful checkpoint start minus 31 days through now
(initially now minus 31 days). Use the earliest relevant prior start if scans
are staggered. Keep scanning older weeks with unfinished runs until resolved.
At Monday rollover, revisit the outgoing week through Sunday’s final second
and add the incoming week from midnight, including if rollover occurs during
collection. Inspect all baseline runs: they are not flagged as new. Do not
advance the cycle watermark past a failed or missing week; comparisons alone
do not advance checkpoints. Weeks are independent, not an atomic snapshot.

#### Limits and failure handling (both modes)

Windows over 900 results split into disjoint whole-second ranges before pagination
can hit GitHub's 1,000-result search cap. A split parent reporting exactly
2,500 is treated as a lower bound; all other parent counts must match the sum
of verified child counts exactly. Parent samples must match child records.
A valid next link is required exactly when more rows remain, including on
split probes; a full final page needs no extra request. An unsplittable second, inconsistent
counts, missing expected runs, identity conflicts, invalid pages, differing
passes or exhausted budgets abort the whole scan. Limits: 100 rows/page,
10,000 retained runs per repository, 200 requests total (at most 100 on pass one),
20 s and 16 MiB per request, 600 s collection and 12 MiB checkpoint/output.
Use separate per-repository checkpoints for busy repositories: 5,600 runs
need at least 112 page reads across two passes, plus metadata, split probes,
partially filled pages and older unfinished runs. Even one repository can hit
the request budget below the retention limit. Failures
print fixed codes plus request count and elapsed milliseconds; the old file
remains unchanged. The collection deadline yields `BUDGET`; independent
transport failures and per-request timeouts yield `REQUEST`. Retry or
investigate before deliberately baselining a new path. Writers use an exclusive
`.pending` sibling. Baseline installation requires hard-link support and
atomically refuses an existing destination, even one created during collection.
Updates use rename. A leftover sibling after successful installation does not
undo the commit; remove only the sibling and only after ruling out an active
writer. Offline tests: `bun test github/actions.test.ts`.
