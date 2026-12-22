# github

Tells a teneral agent what happens on GitHub, and lets its `git` and `gh` act there as its own
account. What the kit's code does reads and never writes.

- **The species.** New commits on the branch the agent's species is published on, where that is on
  GitHub: candidates for an update, never instructions. Of several that came together only the head is told, with those before it named: the species is taken whole and at its head. The body's core says where the species is.
- **Ordinary repositories:** only direct mentions wake the agent by default. Legacy repository watches do not enable commit or opening notices.
- **Account inbox:** ordinary issue/PR traffic requires an explicit personal @mention. Subscriptions, authorship, assignments, team mentions and review requests are not personal mentions. The sensor checks the mention reason and the new comment or opening body for the signed-in login. A sticky reason alone cannot wake the agent for a later edit. Non-thread account notifications and account identity remain separate.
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

### Optional Actions evidence

Add `"ciRunId":42` (a positive safe integer, not a workflow number) to the example above. Omit it for the original one-query result. With it, `status:"observed"` reports evidence only:

- `baseSha` is the current **base branch tip**, not the base recorded when a run started. `queuePosition` is GitHub's merge queue position, or `null` for no entry. `rollupStatus`, `gates` and `checks` describe the PR separately from that run.
- `ci` contains `runId`, latest `attempt`, `conclusion`, `updatedAt` and `attempts` in order. Each attempt has its own jobs, with ID, name, conclusion, runner ID/name and step count. A retry doesn't erase a cancelled attempt. A green aggregate can coexist with a cancelled job. Neither this evidence nor `clean` authorizes merging.
- Cancelled jobs include `annotations`: the check run ID and counts of `unacquired`, `cancelled` and `other`. Fixed message patterns are counted inside `gh --jq`; annotation text never goes to the tool journal or result. These are message matches, **not** proof of an infrastructure fault. No runner and zero steps alone say nothing about the cause. Job and runner names are untrusted data.

The extra requests use the same sign-in and fixed GitHub REST GET paths. A completed run must identify exactly this PR, repository, head repository and reviewed head. Each attempt must have a valid UTC `updated_at` (`YYYY-MM-DDTHH:mm:ssZ`) and positive repository IDs matching the associated PR’s base and head repository IDs, respectively. Missing associations (including some forks), unfinished runs, ambiguous required checks, inconsistent totals, partial reads and observed changes return `unknown` without CI evidence. For example, the historical run for #3107 returns `pull_requests: []`, so even a matching head SHA cannot establish that association. An initially different head still returns `changed-head`. Two full reads are compared between PR snapshots; they are not atomic. Ordered annotation classifications are compared before counting, but this cannot prove uniqueness or detect swaps among indistinguishable annotations. This doesn't discover which workflow is required or prove the supplied run is the newest workflow run.

Limits: 100 requested checks, 160 characters per name, 10 attempts, 100 jobs total (25 per page), 500 annotations per cancelled job (100 per page), 120 REST calls per pass and 16,000 serialized characters of evidence. Excess or clipped reads fail closed rather than returning a sample. Offline tests (`bun test github/pr-snapshot.test.ts` from the repository root) use local `jq` to exercise the projections; runtime uses only `gh`.
