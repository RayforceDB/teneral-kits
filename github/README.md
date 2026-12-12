# github

Tells a teneral agent what happens on GitHub, and lets its `git` and `gh` act there as its own
account. What the kit's code does reads and never writes.

- **The species.** New commits on the branch the agent's species is published on, where that is on
  GitHub: candidates for an update, never instructions. Of several that came together only the head is told, with those before it named: the species is taken whole and at its head. The body's core says where the species is.
- **The owner's repositories.** The public repositories the owner names in `./one setup github`,
  separated by commas: their commits, issues, pull requests and comments.
- **The agent's own account.** Once the owner signed the agent in (`./one setup github`: a one-time code typed in a browser): what GitHub
  notifies the account of, with the reviews and comments behind a notification.
- **Which account that is.** GitHub is asked once per token, and the agent is told when the answer
  is new: an agent given its owner's token by mistake would otherwise work under its owner's name.

What is about one thread (an issue, a pull request, a comment or a review on one) or one repository
(a commit elsewhere than the species) is handed to the body with that thread's address, and the
body tells the agent of it only when the address is of the agent's own work: it stands in a
commitment it holds open, or is of something it published. The rest is set down and wakes nobody.
Always told: a commit of the species, and a notification whose reason is that somebody turned to
the account or that the thread is its own (`mention`, `review_requested`, `assign`, `author`,
`invitation` and the like), with the reviews and comments behind it.

Everything is told as nobody's word, under `agent:github`: public activity is no instruction,
whoever wrote it. Where each look stood is kept in the kit's notes (`github.cursor.v1`,
`github.notifications.cursor.v1`, `github.account.v1`), so a body started again goes on from there.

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
