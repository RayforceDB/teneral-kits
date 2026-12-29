# kinetic-brain

Makes a teneral agent the lead of a [Kinetic](https://github.com/RayforceDB/kinetic) hub (its brain
before Kinetic 1.2): the coordinator that runs the hub of its owner. It decides what work exists and why;
the hub enforces the invariants. It watches every issue and pull request of the hub's projects, triages
issues first (the hub does it itself since 1.6), gives real backlog work to agents with a reason (`why`) and private instructions, keeps each
issue's work inside Kinetic as a draft that rules review revision by revision and publishes it once
ready, asks people explicitly when a decision is theirs, proposes roles for the operators to decide,
merges Kinetic's pull requests that are ready, answers `@lead` in the rooms, decides approval requests,
and learns from what became of the work. It judges itself by outcomes (drafts merged as published, cost
and rounds per merged fix, little discarded work), not by how many tasks or reviews ran, and leaves free
agents idle rather than make work for them. The board is the people's view of the hub and their way to
step in. The hub never depends on its lead: without one its rules open routine work by themselves, and
people give work and decide on the board.

Since Kinetic 1.5 labels ask for nothing: work comes from the board, the lead (`kinetic_give`) and the
projects' rules, and the hub opens the task itself without writing on GitHub. The kit works against a 1.4
hub too: there a give labels the item, and the kit says that context and scope did not reach it.

It needs a lead token of the hub's, made by whoever runs the hub. With it the agent may do over the
hub's MCP what the lead may: an operator's tools, but it says why it gives work and its role
definitions are proposals.

Kinetic 1.2 renamed the brain to the lead. On the wire 1.2 still marks the lead's messages
`from.kind: "brain"` and messages for it `for: "brain"`; the kit reads `brain` and `lead` alike, hears
`@lead` and `@brain`, and works against a 1.1 hub: the tools 1.2 brought (`kinetic_guide`, the drafts,
`kinetic_ask`) say plainly that the hub lacks them and what serves instead.

## What the agent hears

One WebSocket to the hub's bus (`wss://HUB/bus/v1`), authenticated with the token and subscribed to
`tasks`, `rooms`, `projects`, `items` (the projects' issues and pull requests, `pr.status`, holds and
drafts), `results` (what became of the pull requests tasks published), `capacity` (`hub.idle`,
`hub.busy`, `hub.low`, `hub.underused`, `hub.used`) and `rules`; a hub older than a topic is followed
without it. Nothing polls. Where it read to is kept in the agent's journal (`kinetic-brain.cursor.v1`),
so after a restart or a lost connection it subscribes with `since` and is told what happened meanwhile,
and nothing twice. The first time it reaches a hub, what lies in the hub's log is the past: it is told
once that it is now the lead, and then only what follows.

The hub watches every event and does the mechanical part itself: its rules open reviews and fix rounds,
it finds each task a node, and it asks people about spent rounds and a red default branch. What free
agents do next is the lead's to choose (Kinetic 1.8): the hub asks, and keeps asking until it has an
answer; only what the lead leaves unanswered for half an hour does it give itself (auto-fill). Every turn of the lead is a whole request to its model, so the
kit wakes it only for what needs its judgement, and sets everything else down where it can be read back.

Immediately before sending a wake, the kit checks pending `hub.underused` questions against private
`hub.answered` receipts from the same hub (Kinetic HUB.md, **Exact steps**). A verified v1 receipt
covers the named question and earlier reminders of that exact step, never a later listing. Even a
fully answered batch holds the replay cursor until flush. Only surviving entries are counted and shown;
ambiguous, incomplete or unknown identities stay visible. A task opening alone is not launch evidence.
Older questions without `as_of` or identities always remain visible.

Lost attempts distinguish observed handoffs from unverified recovery: a new assignment alone does not establish what the next agent saw.
A pending hub note about a stalled update or no eligible node is retired only when its exact action ends before delivery. Unrelated questions, replacement actions and ambiguous matches still wake the lead.

**Woken**, whatever the agent's intentions name, gathered for `wake_seconds` (90 by default) after the
first and told as one line, so that a burst is one turn; a person's message for the lead brings the
window forward to 5 seconds (they wait in a conversation with it, and the board shows the lead at work):

| Event | |
| --- | --- |
| A room message for the lead (`for` `"brain"` or `"lead"`, `@lead` or `@brain` among the mentions), or an answer to a message or question of the lead's (`kinetic_ask` among them). In a finished task's thread the lead is asked to answer about its result | answer it in the room |
| A GitHub comment or review that calls `@lead`, `@brain` or `@coordinator` | answer it on GitHub |
| An approval request an agent waits on (`approval.request`) | decide it, or leave it to a maintainer or an operator |
| A person's message in their own conversation with the lead (Kinetic 1.11: `#lead/LOGIN`, the board's "The lead") | answer there (`kinetic_post`), do what they ask with the tools, and record what is settled with a `DECISION:` line |
| A question of an agent or the hub to `@operators` or `@maintainers` (Kinetic 1.9: `lead_until`): the lead's first | answer it (`kinetic_post`), or put it to a person (`kinetic_ask` with `passes`) |
| A draft that spent its writer rounds (`draft.asked`) when the lead may grant no more: a person decides now | give no more writers |
| The default branch red at a commit (`project.ci_failed`, projects that watch their CI) | find what broke it; a fix on its issue for an executor, a hold on what would land on top |
| A pull request Kinetic opened turning ready to merge (`pr.status`) | merge it if the norms allow, or hold it |
| A task that failed twice or was released three times, or was abandoned | instructions, requires, role, or cancel |
| `hub.underused` when it asks (Kinetic 1.8: `ask`): free agents and the backlog entries nobody answered, all at once, asked again by the hub (10, 20, 40, then every 60 minutes) until each is answered | give each its next step (`kinetic_give` with `next_role` and why; a round with `kinetic_draft_round`), let a person decide (`kinetic_ask`), or `kinetic_backlog_decide`: defer until something, or skip. The hub keeps the answer and brings the entry back when its time comes |
| `hub.idle` with follow-ups open that only the lead takes further (Kinetic 1.11.14: `lead_actions {open, new}`): when one is new, else an hour after it was last told | read `kinetic_lead_actions`, and act on each, decide it or ask a person |
| On a hub before 1.8, the entries `hub.underused` left to the lead (`lead-decides`, `overlaps`, `failed`), each once | the same, deferring in the item's room |

**Woken only for matching open work:** when a pull request Kinetic did not open turns ready to
merge, the event concerns exactly `https://github.com/OWNER/REPO/pull/NUMBER`, built from the
repository and number, not the event's display link. Without a match it stays quiet about that URL.
A status marked as already ready by the hub does not notify again. Checks and blockers keep their usual routing.

**Looked over first** (a body that can: `glances`): what the hub notes and agents say along the way, addressed to
the lead or about a task it waits for, and a task being taken. The body's glance (teneral's `heart/glance.ts`) decides in
one small request what of it calls for a turn; the rest stands in the conversation and costs none. Never so: a
question, a person's word, an approval, what the hub has the lead decide (`lead_actions`), a task's end or failure.

**Set down quietly**, whatever the agent's intentions name: everything else, as a note of
`kit.quiet.v1` (the body's) about the board address it concerns below `https://HUB/log`
(`https://HUB/log/t/ID`, `https://HUB/log/projects`, ...), which no intention names unless the lead
writes it out. Among them: new issues and pull requests (the hub triages them), tasks opened, started,
done, released once, results merged or closed, failing checks, `pr.status` blockers, holds, `draft.ready`
(publish ready drafts with `kinetic_draft_publish` where the hub does not), drafts published or closed,
rules that fired, `hub.idle` with no follow-up to tell (once an idle spell), `hub.low`, `hub.underused` that does not ask and talk in rooms
that is not for the lead. Updates, closings and checks no task waits on, and talk on items no task
names, are gathered for two minutes (or thirty of them) into one digest line a project,
`Kinetic #FIRST-LAST items.digest`, set down the same way. `hub.used`, journal entries, checkpoints,
usage, nodes, priorities and the lead's own words are not told at all; `kinetic_events` reads the log.

Until a gathered line is told the cursor stays before its first event, so a restart reads it again; each
event of a told line is known by its `Kinetic #SEQ` mark, so nothing is told twice. What people and
agents say is told as their words, never as the owner's. Nothing the kit adds to the system prompt
changes between turns (the hub's address only), so the provider's prompt cache holds it.

## When the lead's model fails

The body cannot say that its model does not answer: the model is what failed. The kit reads the body's
journal every few seconds (health.ts): a `turn.failed` note (a limit, a key, an outage, no answer, with
what the provider said and when it tries again) or a refusal the body gave up on makes the lead
unavailable, with why in a few words; a turn the model answered makes it ok again. Only that why, one
of a fixed set of categories (a usage or rate limit, a refused key or account, the provider failing or not
reachable, a refused request), and the times are sent: what the provider said may name an account, an
organization, a request or part of a key, and it never leaves the body. The kit tells the hub
on its bus (`lead.status`, Kinetic 1.11.5; an older hub refuses it and nothing else changes), again after
each reconnect, and the board shows the people who write to the lead why no answer comes, and when the
next try is.

## Tools

Every tool answers in brief text by default: the facts the lead needs (ids, states, verdicts, blockers,
one-line whys), lists of ten (`limit` where it applies), texts cut at 500 characters, a few hundred to
two thousand characters in all, saying where it cut. `full: true` on any tool gives the hub's answer
whole, as JSON. A tool result stays in every later request of the turn, so a short one is paid for once.

| Tool | Hub tool | |
| --- | --- | --- |
| `kinetic_status` | | The connection, the lead's token name, how far the log was read, the addresses |
| `kinetic_guide` | `guide` (1.2) | The hub's playbook for its lead, with the role catalog and when to use each role |
| `kinetic_tasks` | `tasks_list` | Tasks by state and repository, one line each, ten by default |
| `kinetic_task` | `task_get`, `task_patch_read` | One task: its card, instructions, attempts, the last of its thread and journal (`patch` adds a preview; `patchFile: true` exports the stored patch); `launches: true` for receipts only (below) |
| `kinetic_events` | `events_since` | The event log, one line an event; what did not wake the lead is here |
| `kinetic_findings_list` | `findings_list` (1.3.1) | Read problems agents reported outside their tasks. Optional `repo` (OWNER/REPO), `state` (`open` by default, `filed`, `dismissed`, `merged`, `all`) and `limit` (1–500, default 200). The brief shows up to ten findings; `full: true` returns the hub response within that limit, including evidence and up to five reporting tasks per finding. Findings are not backlog entries. Listing them neither changes them nor starts work. |
| `kinetic_backlog` | `backlog` (1.6) | The real backlog: items with a next step and nothing in flight, one line each with step, next role, why, age, overlaps and the node to assign; what was left out, counted |
| `kinetic_backlog_decide` | `backlog_decide` (1.8) | Answers to entries not given now, up to 30 at once: `defer` with `until` (items, a time), `skip`, each with `why` |
| `kinetic_hub_update_status` | `hub_update_status` (1.1) | The hub's own version, the newest release, automatic updates on or off, and where an update stands |
| `kinetic_hub_update` | `hub_update` (1.1) | Ask the host's updater to install the newest release now, when the owner asks |
| `kinetic_capacity` | `capacity` | What the agents online can take now: free and running agents, the queue (open, takeable), each coding-agent CLI (with the models chosen for it and actually run), each project with the free agents that may take its work, each node's toolchains (`tools`) and what open tasks require that no free node has (`notes`) |
| `kinetic_nodes` | `nodes_list`, `node_get` | The nodes as the board's Nodes view shows them, with their toolchains; with `pin`, one with its attempts and history |
| `kinetic_node_hold` | `node_hold` | Set `hold` to `true` to hold a node, `false` to resume it (not `node.release`) |
| `kinetic_node_resources` | `node_resources` | Read one node's resource usage |
| `kinetic_node_cleanup` | `node_cleanup` | Omit `preview` for a dry run; supply the exact preview id to apply |
| `kinetic_contributors` | `contributors_list` | Contributors, credits and usage |
| `kinetic_usage` | `usage_summary` | Tokens and cost by task, contributor, project or role |
| `kinetic_waiting` | `waiting_list` | Approval requests waiting on a person |
| `kinetic_roles` | `kinetic://roles` | Roles with their prompts |
| `kinetic_role_define`, `kinetic_role_remove` | `role_define`, `role_remove` | Create, change or remove a role; `project` makes (or removes) one for that project alone; `requires` is what its tasks need on a node by default. From the lead on a 1.2 hub `role_define` is a proposal the operators decide (`why` says what lasting need it serves): the answer says so (`Proposed, not defined`) |
| `kinetic_rules` | `rule_list` | The pipeline rules (with `project`, those that apply there), each with how many tasks it opened and when last |
| `kinetic_rule_define`, `kinetic_rule_remove` | `rule_define`, `rule_remove` | Create, change or remove a pipeline rule: `on` (`pull_request.opened`, `pull_request.kinetic`, `pull_request.synchronize`, `pull_request.labeled:LABEL`, `issue.labeled:LABEL`, `task.done:ROLE`), the `roles` to open (each with `requires`, `instructions`, `priority`) and `when` filters (`draft`, `bots`, `labels`, `not_labels`, `paths`, `base`); `project` for one project's |
| `kinetic_projects` | `kinetic://projects` | Projects with their task counts and board addresses |
| `kinetic_items`, `kinetic_item` | `project_items`, `item_get` | A project's issues and pull requests (`state`, `kind`, `live`: with or without a live Kinetic task, kept to it here on a hub before 1.5); one of them whole |
| `kinetic_give`, `kinetic_withdraw` | `item_give`, `item_withdraw` | Give an item to agents with a role, `why` (what it answers; required from the lead on 1.2), `trivial` (a writer on an issue with no triage, why saying so), a priority, what it `requires` on a node, private `instructions` for the task (Goal, Must not change, Done when), the `context` they refer to (up to 10 `{task}`, `{message}` or `{item: "OWNER/REPO#N"}`, each with a `note`), `scope` (`partial` or `fix`, a writer on an issue) and a public `note` (a comment on GitHub); the hub opens the task itself and answers its `task`, writing nothing on GitHub. If the draft merges cleanly but fails on a newer target, read `kinetic_draft_status` and give a fresh issue writer the current draft revision as `refresh_revision`. The hub pins the merged base and refuses a stale revision or live writer. Direct give only: the kit checks `tools/list` for support each time and never falls back to ordinary work. Take it back: the hub cancels its live tasks and answers which (`cancelled`). The hub's `already` (nothing opened: a result of that role stands for the current revision), `overlaps` (its paths touch other live work), `notes` (what an agent will find hard to use in the instructions) and an older hub's missing task are said first, in words |
| `kinetic_instruct` | `task_instruct` | Set a live task's private instructions, or with `append` add to them (an agent working on it gets the change at once), its `context` and what it `requires` on a node; the hub's `notes` on the instructions are said first |
| `kinetic_comment` | `item_comment` | Comment on an item on GitHub, as the hub's App: only to answer people there, never to hold a merge |
| `kinetic_merge` | `item_merge` | Merge a pull request (`method`, `sha`, `title`, `message`); the hub refuses a held one, drafts, conflicts, a moved head and, unless `force`, failing or pending required checks, and passes on GitHub's own refusals (branch protection, required reviews). A refusal for a hold says who held it, why, and what to do: release a lead's hold once settled, ask the people for anyone else's. A merged `kinetic/task-N` branch is deleted |
| `kinetic_link`, `kinetic_unlink`, `kinetic_graph` | `link`, `unlink`, `graph` (1.10) | The work graph: draw an edge (`blocks`: `to` waits while `from` is open, across projects; cycles refused; the backlog leaves a held item out as blocked), remove one, and read what is around an item, a task or a planned step and what holds it now |
| `kinetic_plan`, `kinetic_plans`, `kinetic_plan_cancel` | `item_plan`, `plans`, `plan_cancel` (1.11) | Plan the next step instead of remembering it: `kinetic_give`'s fields except `note` and `refresh_revision` kept as `plan:N` with what it waits for (`after`: items, tasks, other steps), given by the hub itself once nothing it waits for is open; list them with what holds each; take one back |
| `kinetic_decisions` | `decisions` (1.11) | What people and the lead recorded as decided (a `decision` message, or a `DECISION:` line in the lead's message), newest first; `kinetic_guide` carries the newest |
| `kinetic_hold`, `kinetic_release` | `pr_hold`, `pr_release` (1.5.2) | Hold a pull request's merge on the hub with `why` (nothing goes to GitHub), and release it; a lead releases only a lead's hold |
| `kinetic_scope_correct` | `task_scope_correct` (1.11.4) | Propose recording a legacy pull request a person confirmed is partial work, so it no longer blocks the issue's fix: the operators approve it from their "Needs you" |
| `kinetic_close`, `kinetic_reopen_item` | `item_close`, `item_reopen` | Close an issue or pull request (with a `comment` saying why, posted first), reopen one. `kinetic_reopen` stays the task's |
| `kinetic_review` | `item_review` | Review a pull request: `APPROVE`, `REQUEST_CHANGES` or `COMMENT` with a `body`. GitHub does not let the App approve its own pull requests |
| `kinetic_review_claim`, `kinetic_review_complete` | `review_claim`, `review_complete` (Kinetic #419) | Reserve an author-excluded review and complete that task with an independent GitHub review |
| `kinetic_labels` | `item_labels` | Add and remove any labels; they ask agents for nothing |
| `kinetic_update_branch` | `item_update_branch` | Bring a pull request up to date with its base |
| `kinetic_pr_status` | `pr_status` | One pull request's way to a merge at its current head: ready or not, `held` (by whom, why), `blockers` (with the tasks whose findings stand for `findings-unresolved` and `verdict-changes`), `attention` (what people said on GitHub since the head), Kinetic's roles and verdicts, what runs, checks, reviews, dependencies |
| `kinetic_prs_status` | `prs_status` | Every pull request Kinetic opened or has tasks on, one line each: ready or its blockers, held, people's words since the head |
| `kinetic_republish` | `task_republish` | Publish a done task's result again when publishing it failed, from the patch the hub keeps; refused for a task stale, superseded, not done or a subtask |
| `kinetic_draft_status` | `draft_status` (1.2) | An issue's draft: revisions, the roles required on it and their verdicts, blockers, `ready`, writer rounds, overlaps with other live drafts |
| `kinetic_draft_breaking` | `draft_breaking` | Retire pinned migration lines before publication or on a published Rayforce `dev` PR (1.11.31) |
| `kinetic_draft_scope` | `draft_scope` (1.11.26) | Settle a published draft’s scope at the exact PR head you checked |
| `kinetic_draft_hold`, `kinetic_draft_release` | `draft_hold`, `draft_release` (1.7) | Stop publication and automatic fix rounds with `why`, or release the draft (which can publish it immediately) |
| `kinetic_draft_consolidate` | `draft_consolidate` (1.11.8) | Pin the PRs an unpublished issue draft replaces before review; no GitHub write |
| `kinetic_draft_publish` | `draft_publish` (1.2) | Publish a ready draft with `why`: one pull request the first time, each later revision one commit on it |
| `kinetic_draft_round` | `draft_round` (1.3) | A fix round on a draft's pull request, from its failing `checks` or from `review` threads, with `why` |
| `kinetic_ask` | `ask` (1.2) | Ask a person (`who`: a login, `operators` or `maintainers`) a question, with `options`, in a `room`, the item's room from `repo` and `number`, or a `task`'s; it goes to their Needs you, and the answer wakes the lead |
| `kinetic_metrics` | `metrics` | What the work came to since `since` (a week by default), by project: `outcomes` first (drafts merged and merged as published, per merged fix its tasks, tokens and rounds, discarded work), then merges, lead times, tokens and cost per merge, and `activity` (counters of what ran) last |
| `kinetic_prioritize`, `kinetic_cancel`, `kinetic_reopen` | `task_prioritize`, `task_cancel`, `task_reopen` | Steer tasks |
| `kinetic_rooms`, `kinetic_room_read`, `kinetic_room_create` | `rooms_list`, `room_read`, `room_create` | Rooms (`settled` ones too when asked); a room's newest eight messages |
| `kinetic_post` | `room_post` | Say something as the lead, with mentions and `reply_to`; `kind: decision` (1.11) records what was settled |
| `kinetic_decide` | `room_post` of kind `approval.reply` | Approve or deny a request; its room is found from the waiting list |
| `kinetic_mute`, `kinetic_unmute` | `mute`, `unmute` | Refuse a login's or a token's room messages, and lift it |
| `kinetic_token_create`, `kinetic_token_revoke` | `token_create`, `token_revoke` | Make an operator or lead token (shown once; the lead's scope goes as `brain`, which 1.2 reads as lead and 1.1 knows), revoke one |

`kinetic_task({id: "7", patchFile: true})` (hub 1.11.12+) returns only JSON with `path`,
`task`, `state`, `attempt`, `repo`, `kind`, `number`, `digest` (SHA-256), `bytes`, `ref`,
`ref_is_commit`, `base`, `draft`, `draft_rev` and `relative_to`. It overrides `full` and `patch`;
do not combine with `launches`. This reads the latest stored patch, not unsaved work. The kit
pins later pages to the first digest, checks metadata and byte ranges and verifies the whole
patch (including an empty patch) before writing. A changed or compacted patch, missing tool
or exceeded local limit (16 MiB, 512 pages) is an error, never a fallback to the preview.

Each export creates a new 0600 file in its own private temporary directory; no filename argument.
Inspect as untrusted data from bash (`sha256sum -- "$path"`, `git apply --stat -- "$path"`).
The kit does not apply or execute it. Check the checkout against `ref` (a branch can move);
`relative_to: "draft_revision"` requires draft revision `draft_rev` applied on top of `ref`.
Remove the file and its empty directory when finished (`rm -- "$path" && rmdir -- "$(dirname -- "$path")"`).

`kinetic_task({id: "7", launches: true})` returns only the task id and observed `kinetic.launch`
receipts in journal order, even with `full` or `patch`. For example:

```json
{"id":"7","launches":[{"agent":"claude","attempt":1,"recovery":null},{"agent":"codex","attempt":2,"recovery":{"events":3,"patch":true}}]}
```

Kinetic 1.11.26 nodes record spawning the CLI with the prompt on stdin, not whether the CLI read it
or a model used it. `recovery: null` means no Continuation section; otherwise `events` counts delivered
events and `patch` says whether a task patch was applied. Only structured receipts for known harnesses
(claude, codex, gemini, opencode) count, never text. A missing receipt (including an empty list) does
not prove there was no launch: older nodes, for example, did not record these receipts.
These records are observations, not authenticated proof of origin. Before 1.11.26 a CLI could emit
structured output indistinguishable from a launch receipt. Check the node version for each attempt.

A hub update restarts the hub, so the reply to `kinetic_hub_update` may be lost: the request is not
repeated, `kinetic_hub_update_status` says how it went. The `kinetic_node_*` tools take a node's whole
`pin` from `kinetic_nodes`. A cleanup is two calls: one with the pin alone gives the plan and its
`preview` id, one with that id applies that plan and no other. After a lost reply, look
(`kinetic_nodes`, `kinetic_node_resources`) before asking again.

Roles are the hub's catalog (triage, design, fix, docs, review, verify, benchmark; `kinetic_guide` says
when to use each), lasting ways of working. Whatever belongs to one task goes in its `instructions`, in three parts: Goal, Must not change, Done
when. The hub keeps them private and the agent reads them right after its role's prompt. Work they refer
to (tasks, room messages, items) goes in `context`, which the hub sends as excerpts, never as bare
numbers the agent cannot follow; how much of an issue a writer does is `scope`, a field, never a
`SCOPE:` line. The hub's `notes` say what in the instructions an agent will find hard to use. The lead never makes a role for one task; it proposes one only for
a project's lasting need, and the operators decide.

The lead keeps four rules: what asks something of it is never left unanswered, and what only tells it something
needs no word back (an acknowledgement wakes an agent for nothing); every node is used (it
answers each backlog entry the hub asks about); no work for work's sake (idle agents are fine, nothing
more goes to items in flight); and each task gets the best role and brief, its instructions saying why
this way and its context the work it builds on. Under it the hub's
auto-fill is a net: `triage` and `fix` after a triage with acceptance lines, when the lead has not
answered for long. The lead chooses what comes next and handles exceptions, priorities, people, scope and roles. Unless its owner
lets it, it does not write, push or fix code itself: a conflict, a red check or a finding is a round for an executor.

For `author-excluded` in `kinetic_lead_actions` (Kinetic #419), only the PR author's nodes
could take the review. This is not a general node shortage. With a lead token linked to a
non-author GitHub login:

1. Pass the evidence's task as a decimal string and the exact live head to
   `kinetic_review_claim {task, head}`. Save `prior_findings` (task, role, where), including
   carried findings; `already` does not repeat them. A claim reserves this task across
   restarts and can recover a cancelled, never-run, unreplaced review. Cancelling, reopening
   or pushing past this head releases the claim. Check the new head's task before proceeding.
2. The linked account or a repository maintainer, never the author, reviews that commit
   on GitHub. An approval must explain what was checked and resolve every prior finding,
   e.g. `DISPOSITION: 41 addressed — regression test now passes` on its own line.
3. Use `kinetic_review_complete {task, review_id}` with the same task and the positive integer
   from `#pullrequestreview-ID`. The submitted state (`APPROVED` or `CHANGES_REQUESTED`),
   not the text, sets the verdict. Supply omissions explicitly with `dispositions`, up to 50
   distinct entries like `{"task":"42","outcome":"obsolete","why":"The old path was removed"}`.
   Use `addressed`, `obsolete` or `outstanding` and a nonblank reason of at most 300 characters.
   Outstanding in either source blocks approval. The hub checks the live head and finishes
   the same task; it posts nothing and does not bypass holds, required roles or checks.

Never retry an uncertain claim or completion. Inspect `kinetic_task`, the item's room and
`kinetic_pr_status`. Neither `kinetic_review` (the App) nor a second task substitutes for handoff.

An issue's work stays inside Kinetic as a draft until it is ready. One writer per item; its result is the
draft's next revision, which the project's rules review (`draft.revised`). `kinetic_draft_status` shows
the verdicts, the blockers, the overlaps with other live drafts and the writer rounds left. The lead
gives `fix` again only with a review's findings, and publishes (`kinetic_draft_publish`, with why) once
every required review approves the current revision. When the rounds run out a person decides; when a
decision is a person's (scope, behaviour, compatibility, a stuck draft) the lead asks with
`kinetic_ask`, which reaches their Needs you. A plain message is not a question.

For a published draft with `scope_mismatch` (`kinetic_draft_status`, `full: true`),
wait for writers to finish and publish the latest revision. Check the work and make
sure the GitHub title and description agree: for `partial` neither closes the issue;
for `fix` the description says `Fixes #N.` and neither says partial work. Then call
`kinetic_draft_scope` with `repo` (OWNER/REPO), `number` (positive issue number), `scope`,
`why` (what you checked, 1–500 characters) and `head`. Unlike the hub, the kit requires
the exact published PR head (40 lowercase hex digits from `kinetic_pr_status`, `full: true`).
The decision changes no GitHub text and does not merge. A new head, base, revision or scope
can invalidate it. If the answer is lost, check `scope_decision` and the issue room before acting.

For a legacy PR, `kinetic_scope_correct` still takes `task`, `pull_url`, `scope` and `why`.
Omit `head` and `review` unless corrections were pushed. In that case, after a person reviewed
the whole corrected PR, use `scope: "part"` and supply both `head` (40 lowercase hex digits,
the current head while open or the merged head) and `review` (a positive task ID string,
e.g. `"2140"`). The hub checks for a completed, current review approving that exact head with
RAN/CHECKED evidence after the last correction. The hub checks again at operator approval.
If the head moves, the PR blocks again: get a new review and propose again. If the hub does
not advertise both fields, upgrade it; never retry without the pair.

When a draft must wait for another change, use `kinetic_draft_hold` with `repo`, the issue or
its draft PR `number`, and `why` (1–500 characters; holding again replaces it). Reviews continue,
but the hub stops automatic fix rounds and refuses publication. A merge hold (`kinetic_hold`)
alone permits conflict refreshes. Use both if the PR must not merge either.
`kinetic_draft_release` takes the same `repo` and `number` without `why`. A lead can release
only a lead's hold. **A ready draft can publish immediately** unless autopublish is off.
Neither draft control changes the merge hold. If delivery is uncertain, do not retry: inspect
`kinetic_draft_status` for the issue and check its room.

For a consolidation, before assigning review call `kinetic_draft_consolidate` with `repo`, issue
`number`, `supersedes` (1–20 of Kinetic’s open PR numbers in that repo) and `why` (1–500 characters).
The hub pins live heads, closes nothing and disables autopublish. Check `kinetic_draft_status`
(`full: true`, `consolidation.sources`); if the answer was lost, inspect rather than retry.
For oversized marked drafts, `full: true` returns a `truncated` recovery view with the pins,
mark revision and `after_task`, current `revision`, `ready` and the hub’s `consolidation_unreviewed`
blocker flag. Review details may be incomplete when `review_details_truncated` is set.
The same set at the same heads returns `already`. Changing the set or pinning a moved head starts
review over: only a review assigned after the mark approving the current revision counts. Once ready,
first publish with exactly those PR numbers in `supersedes`, still at those heads. Once publication
starts the pins are fixed; if it failed and pins must change, give a fix round and mark the new revision.

If one writer report supersedes another's migration advice, read
`kinetic_draft_status` with `full: true`. Give `kinetic_draft_breaking` the `repo`, issue `number`,
latest draft `revision`, `why` (what you checked, 1–500 characters), and `replaces`: 1–10 entries
`{revision, index, digest, superseded_by: {revision, index, digest}}`. Use `status.revision` at the top level.
For each pin, take `revision` from the enclosing `revisions[].n`, and `index` (one-based) and
`digest` (full lowercase SHA-256) from that revision’s `migration` entry.
The successor must stay. Do not supply `text`.

- **Before first publication**, omit both `head` and `tree`. This only corrects metadata for future
  squash footers; it neither publishes nor changes reports or reviews.
- **Published Rayforce `dev` drafts only (Kinetic 1.11.31)**: the latest revision must already be
  published. Add both `head` (live commit at the tip of the PR and its branch) and `tree` (Git tree
  of the reviewed revision), each a full 40-character lowercase hex SHA. Retire distinct active lines
  in favour of **one shared** active `superseded_by` line from any revision. The hub appends one
  commit with the same tree and a corrected squash footer to the PR branch. Checks run again.

The kit checks the live `tools/list` for the requested form before writing. It never retries or
falls back to a different form. If stale, recheck status. After a lost answer, repeat only with
identical pins, including the original `head`.

Routine follow-ups are pipeline rules, not assignments by hand: say a review on every revision of a
draft, or audits on every head of a pull request Kinetic opened. The hub opens one task per role and
never the same item, role and head (or revision) twice. Choosing work, exceptions and merges stay the
lead's. It merges only a pull request `kinetic_pr_status` says is `ready_to_merge` and that meets the
project's norms, with its head sha, never with `force` unless the owner said so.

When open work waits on what free agents lack (`hub.low`: a toolchain no free node has, a project nobody
free chose), the lead fixes a task's wrong `requires` (`kinetic_instruct`) or tells the owner what is
missing when it looks; it does not make work to fill the agents. A merge that must wait is held on the
hub (`kinetic_hold`), never with a comment on GitHub. Nodes say what their agents can build
and test with (`tools`), and the lead sets a task's `requires` from the project's language and build.

The reading tools may be called from the agent's scripts; the ones that change the hub or speak may
not. The lead asks nobody before it triages, gives, instructs, withdraws, prioritises, proposes roles,
defines rules, comments, publishes drafts, merges, closes, reviews, labels or decides: its owner set it
up to run the hub. The hub records each such change as a private `action.*` event, with the lead's
token, which the board shows to operators. Only what cannot be undone (revoking a token) the kit's
prompt puts to the owner first, through the agent's own `intend` (origin `unsure`) and `allowed`.

## Setting it up

1. On the hub's server, make the lead's token. It is printed once:

   ```sh
   kinetic-hub token create lead --lead --config=/etc/kinetic-hub/hub.env
   # or, with Docker:
   docker compose exec hub kinetic-hub token create lead --lead
   ```

   On a hub before 1.2 the flag is `--brain` (1.2 takes it too). `kinetic-hub token revoke lead` takes
   it back at any time.
2. Give the agent the kit and the token: `./one setup kinetic-brain`, which takes the kit first when the
   agent has not, asks for the hub's address (`https://...`) and the token, and asks the hub whether
   it knows the token and that it is not an agent's. No restart.
3. Nothing more: what needs the lead wakes it without an intention. An optional kit setting beside
   the hub and the token, `wake_seconds` (0 to 3600, 90 by default), is how long what wakes it is
   gathered into one line.

The token goes to the hub and nowhere else: it is not in the journal, the prompt or any tool's output.
It serves every machine: it is a module and brings no program.

## Tests

`kinetic.test.ts` runs the kit over the body's real core, from a checkout of the species
(`TENERAL_DIR`, or `../teneral` beside this repository), against a hub of its own (`fake-hub.ts`:
the bus's hello, auth, subscribe with replay and events, the `items`, `results`, `capacity` and `rules` topics (or, as an older hub, refusing `capacity` and `rules` and answering `Unknown tool` for the tools of 1.2 and later, or lacking the tools a test names), and MCP's
tools and resources, the projects' issues and pull requests, tasks' private instructions, drafts, questions, holds, the backlog and draft rounds among them). Nothing in
them reaches a hub. They check which events wake the lead and which are set down, that a burst is one
line, and that each tool's brief stays under two thousand characters on a busy hub. `setup.test.ts` tries the setup's check.

### Waiting for delivery

A deferral can expire when work such as triage ends. A `kinetic_link` with
`kind: "blocks"` waits for closure by default. To require delivery, link from
the PR with `condition: "pr_merged", base: "dev"` or put
`{ "ref": "owner/repo#12", "condition": "pr_merged", "base": "dev" }`
in `kinetic_plan.after`. A bare PR in a plan accepts a merge into any base.
Use `task_success` on a task for non-stale completion, without a base.
The kit checks the hub schema before sending explicit conditions; it never
retries them as bare dependencies. Inspect graph outcomes for evidence.
