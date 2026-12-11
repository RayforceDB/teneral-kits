# pr-snapshot

`pr_snapshot` takes, for example:

```json
{"repo":"example/project","pr":7,"reviewedSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","requiredChecks":["CI","lint"]}
```

One fixed `gh api graphql` query reads the PR and the rollup on its last commit. `changed-head` means the reviewed SHA no longer matches; check results are not attributed to the old review. `clean` requires an open non-draft PR, GitHub's `MERGEABLE` and `CLEAN`, an approved or null (no review decision) aggregate review, and exactly one successful result for every supplied name. `not-clean` includes the observed gates and per-name results: inspect these to distinguish waiting from failure. `unknown` is not a pass. No outcome grants approval or guarantees the PR stays unchanged.

Names are exact and case-sensitive, not workflow or app identities. The tool does not discover branch rules or verify individual reviewers. It treats neutral/skipped as not passed, duplicate names as ambiguous, and more than 100 contexts as unknown rather than trusting a partial page. The caller must supply a nonempty list.

Run `bun test` for offline fixtures. At runtime the kit calls the body’s `bash` tool, which resolves `gh` in its shell environment. It uses that CLI’s existing authentication for github.com. The command identifies the repository and PR; the tool journal can contain the shell output, including check names beyond those requested. No token is requested and raw CLI diagnostics are not returned in the snapshot.

`clean` is a point-in-time observation, not approval. A null review decision does not establish that anyone reviewed the PR. `not-clean` may also mean that GitHub has not determined a gate yet.
