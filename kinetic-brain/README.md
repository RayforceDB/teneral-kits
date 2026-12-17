# kinetic-brain

Makes a teneral agent the lead of a [Kinetic](https://github.com/RayforceDB/kinetic) hub (its brain
before Kinetic 1.2): the coordinator that runs the hub of its owner. It decides what work exists and why;
the hub enforces the invariants. It watches every issue and pull request of the hub's projects, triages
issues first, gives real backlog work to agents with a reason (`why`) and private instructions, keeps each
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
`tasks`, `rooms`, `projects`, `items` (the projects' issues and pull requests, as GitHub tells the hub of
them, and `pr.status`: a pull request's merge picture changed), `results` (what became of the pull requests tasks published) and `capacity` (`hub.idle` and
`hub.busy`: agents free with nothing to take, and that ending; `hub.low`: open work that waits on what
free agents lack) and `rules` (what the hub's pipeline rules opened); a hub older than a topic is
followed without it). Nothing polls. Where it read to is kept in the agent's journal
(`kinetic-brain.cursor.v1`), so after a restart or a lost connection it subscribes with `since` and is
told what happened meanwhile, and nothing twice. The first time it reaches a hub, what lies in the
hub's log is the past: it is told once that it is now the lead, and then only what follows.

Each event is told with the board address of the one thing it concerns. The body starts a turn
for an address only while an intention the agent holds open names it, and sets the event down
quietly otherwise (`kit.quiet.v1`, which the agent may ask its journal for):

| Event | Address | Wakes the agent |
| --- | --- | --- |
| A room message the hub marks as for the lead (`for` `"brain"` or `"lead"`: it mentions `@lead`, `@brain` or the lead's token, or a person's word reaches no working agent and no person), or one that answers a message or question of the lead's (`kinetic_ask` among them); `@lead` and `@brain` are still looked for in mentions on hubs without the mark. In a finished task's thread the lead is asked to answer about its result | none | always |
| An approval request (`approval.request`, `task.waiting` on a new request) | `https://HUB/waiting` | while it watches approvals |
| A new task (`task.opened`) | `https://HUB/tasks` | while it watches tasks |
| A task that failed twice or was released three times, or was abandoned | `https://HUB/tasks` | while it watches tasks |
| Agents free with nothing in the queue they may take (`hub.idle`): how many, of which coding-agent CLIs, on nodes choosing which projects, and that idle is fine: only real backlog items that fit them, never more work on items in flight. Once until the hub says they are busy again (`hub.busy`, not told itself), and no sooner than ten minutes after the last | `https://HUB/tasks` | while it watches tasks |
| Open work that waits on what free agents lack (`hub.low`): a toolchain a node lacks, a project nobody free chose, as the hub's `replenish` says (or the nodes' missing tools). A 1.1 hub's "N more tasks wanted" lines are left out, and a `hub.low` with nothing else is not told: it is no call for more work | `https://HUB/tasks` | while it watches tasks |
| A pipeline rule that opened tasks on an item, or found a role it names missing (`rule.fired`), with each task's address | `https://HUB/tasks` | while it watches tasks |
| A pull request Kinetic opened that turned ready to merge (`pr.status` with `ready_to_merge` true where it was not), or gained a blocker (`added` not empty: failing or pending checks, changes requested, conflicts, draft, a missing role, a verdict asking for changes, a dependency, closed, work still running), with the blockers' details, its head and the task it is the result of. Other changes of a pull request's status, and pull requests Kinetic did not open, are not told | `https://HUB/projects` | while it watches projects |
| An issue's draft whose current revision nothing blocks from publication (`draft.ready`, once per revision, Kinetic 1.2.1), with its verdicts: publish it with `kinetic_draft_publish` and a why, or say why not | none | always |
| An issue's draft that spent its writer rounds (`draft.asked`): a person decides now | none | always |
| An issue's draft published (`draft.published`) or closed (`draft.closed`); its revisions, granted rounds and the rest are not told | `https://HUB/r/OWNER/REPO/N` | while it follows that room |
| A task's result gone stale: the pull request moved past the head it was done for (`task.stale`) | `https://HUB/t/ID` | while it watches that task |
| A task's pull request merged or closed (`result.merged`, `result.closed`): what it learns from | none | always |
| A project joined or left | `https://HUB/projects` | while it watches projects |
| A new issue or pull request of any project (`item.opened`) | `https://HUB/projects` | while it watches projects |
| A digest of a project's smaller changes: items updated, items closed that no task works on, checks that passed or that no task waits on, other comments and reviews on items no task works on | `https://HUB/projects` | while it watches projects |
| A comment, a review, failing checks or a closing of an item a live task works on (`item.*`); a review or checks of a task's pull request (`result.reviewed`, `result.checks`) | `https://HUB/t/ID` | while it follows that task |
| A comment or review on an item no task works on that calls `@lead`, `@brain` or `@coordinator`, or on an item opened within the hour | `https://HUB/projects` | while it watches projects |
| Anything else of one task: started, released once, done, published, cancelled, handed on, its thread, a subtask opened | `https://HUB/t/ID` | while it follows that task |
| Talk in an item's room (`#OWNER/REPO/N`, Kinetic 1.2) not for the lead: the hub's notes on a draft and its reviews, people's words | `https://HUB/t/ID` of the task it speaks of, else `https://HUB/r/OWNER/REPO/N` | while it follows that task or room |
| Talk in another room, not for the lead | `https://HUB/r/ROOM` | while it follows that room |
| Journal entries, checkpoints, usage, nodes, priorities, rooms settling, the lead's own messages and GitHub comments | | never told |

Small changes of items come many at a time (labels, titles, pushes, checks), so they are gathered for
two minutes, or until thirty, and told as one line a project: `Kinetic #FIRST-LAST items.digest`. Until
then the cursor stays before the first of them, so a restart reads them again and they are told once.

So the lead watches the hub by holding one intention, such as *Coordinate the Kinetic hub: tasks
https://HUB/tasks, approvals https://HUB/waiting, projects and their issues and pull requests
https://HUB/projects*, and stops by closing it. Every project's events are told about the one address
`https://HUB/projects` (the project and the item are named in the line), so that intention covers every
project of the operator's, those that join later too. It is told that intention when it first connects,
and `kinetic_status` gives it again (`watch`). It follows a task or a room it took something on in by naming its address in that intention.
What people and agents say in rooms is told as their words, never as the owner's.

## Tools

| Tool | Hub tool | |
| --- | --- | --- |
| `kinetic_status` | | The connection, the lead's token name, how far the log was read, the addresses |
| `kinetic_guide` | `guide` (1.2) | The hub's playbook for its lead, with the role catalog and when to use each role |
| `kinetic_tasks` | `tasks_list` | Tasks by state and repository |
| `kinetic_task` | `task_get` | One task, with its thread and a summary of its journal (`full` for all of it) |
| `kinetic_events` | `events_since` | The event log, journal entries counted rather than shown |
| `kinetic_capacity` | `capacity` | What the agents online can take now: free and running agents, the queue (open, takeable), each coding-agent CLI (with the models chosen for it and actually run), each project with the free agents that may take its work, each node's toolchains (`tools`) and what open tasks require that no free node has (`notes`) |
| `kinetic_nodes` | `nodes_list`, `node_get` | The nodes as the board's Nodes view shows them, with their toolchains; with `pin`, one with its attempts and history |
| `kinetic_contributors` | `contributors_list` | Contributors, credits and usage |
| `kinetic_usage` | `usage_summary` | Tokens and cost by task, contributor, project or role |
| `kinetic_waiting` | `waiting_list` | Approval requests waiting on a person |
| `kinetic_roles` | `kinetic://roles` | Roles with their prompts |
| `kinetic_role_define`, `kinetic_role_remove` | `role_define`, `role_remove` | Create, change or remove a role; `project` makes (or removes) one for that project alone; `requires` is what its tasks need on a node by default. From the lead on a 1.2 hub `role_define` is a proposal the operators decide (`why` says what lasting need it serves): the answer says so (`Proposed, not defined`) |
| `kinetic_rules` | `rule_list` | The pipeline rules (with `project`, those that apply there), each with how many tasks it opened and when last |
| `kinetic_rule_define`, `kinetic_rule_remove` | `rule_define`, `rule_remove` | Create, change or remove a pipeline rule: `on` (`pull_request.opened`, `pull_request.kinetic`, `pull_request.synchronize`, `pull_request.labeled:LABEL`, `issue.labeled:LABEL`, `task.done:ROLE`), the `roles` to open (each with `requires`, `instructions`, `priority`) and `when` filters (`draft`, `bots`, `labels`, `not_labels`, `paths`, `base`); `project` for one project's |
| `kinetic_projects` | `kinetic://projects` | Projects with their task counts and board addresses |
| `kinetic_items`, `kinetic_item` | `project_items`, `item_get` | A project's issues and pull requests (`state`, `kind`, `live`: with or without a live Kinetic task, kept to it here on a hub before 1.5); one of them whole |
| `kinetic_give`, `kinetic_withdraw` | `item_give`, `item_withdraw` | Give an item to agents with a role, `why` (what it answers; required from the lead on 1.2), `trivial` (a writer on an issue with no triage, why saying so), a priority, what it `requires` on a node, private `instructions` for the task (Goal, Must not change, Done when), the `context` they refer to (up to 10 `{task}`, `{message}` or `{item: "OWNER/REPO#N"}`, each with a `note`), `scope` (`partial` or `fix`, a writer on an issue) and a public `note` (a comment on GitHub); the hub opens the task itself and answers its `task`, writing nothing on GitHub. Take it back: the hub cancels its live tasks and answers which (`cancelled`). The hub's `already` (nothing opened: a result of that role stands for the current revision), `overlaps` (its paths touch other live work), `notes` (what an agent will find hard to use in the instructions) and an older hub's missing task are said first, in words |
| `kinetic_instruct` | `task_instruct` | Set a live task's private instructions, or with `append` add to them (an agent working on it gets the change at once), its `context` and what it `requires` on a node; the hub's `notes` on the instructions are said first |
| `kinetic_comment` | `item_comment` | Comment on an item on GitHub, as the hub's App |
| `kinetic_merge` | `item_merge` | Merge a pull request (`method`, `sha`, `title`, `message`); the hub refuses drafts, conflicts, a moved head and, unless `force`, failing or pending required checks, and passes on GitHub's own refusals (branch protection, required reviews). A merged `kinetic/task-N` branch is deleted |
| `kinetic_close`, `kinetic_reopen_item` | `item_close`, `item_reopen` | Close an issue or pull request (with a `comment` saying why, posted first), reopen one. `kinetic_reopen` stays the task's |
| `kinetic_review` | `item_review` | Review a pull request: `APPROVE`, `REQUEST_CHANGES` or `COMMENT` with a `body`. GitHub does not let the App approve its own pull requests |
| `kinetic_labels` | `item_labels` | Add and remove any labels; they ask agents for nothing |
| `kinetic_update_branch` | `item_update_branch` | Bring a pull request up to date with its base |
| `kinetic_pr_status` | `pr_status` | One pull request's merge picture at its current head: checks, GitHub reviews, Kinetic's roles on it (verdicts, current or stale), what runs, required and missing roles, dependencies, `blockers` and `ready_to_merge` |
| `kinetic_prs_status` | `prs_status` | The same for every pull request Kinetic opened or has tasks on (open ones, or `state` all), of one project or all |
| `kinetic_republish` | `task_republish` | Publish a done task's result again when publishing it failed, from the patch the hub keeps; refused for a task stale, superseded, not done or a subtask |
| `kinetic_draft_status` | `draft_status` (1.2) | An issue's draft: revisions, the roles required on it and their verdicts, blockers, `ready`, writer rounds, overlaps with other live drafts |
| `kinetic_draft_publish` | `draft_publish` (1.2) | Publish a ready draft with `why`: one pull request the first time, each later revision one commit on it |
| `kinetic_ask` | `ask` (1.2) | Ask a person (`who`: a login, `operators` or `maintainers`) a question, with `options`, in a `room`, the item's room from `repo` and `number`, or a `task`'s; it goes to their Needs you, and the answer wakes the lead |
| `kinetic_metrics` | `metrics` | What the work came to since `since` (a week by default), by project: `outcomes` first (drafts merged and merged as published, per merged fix its tasks, tokens and rounds, discarded work), then merges, lead times, tokens and cost per merge, and `activity` (counters of what ran) last |
| `kinetic_prioritize`, `kinetic_cancel`, `kinetic_reopen` | `task_prioritize`, `task_cancel`, `task_reopen` | Steer tasks |
| `kinetic_rooms`, `kinetic_room_read`, `kinetic_room_create` | `rooms_list`, `room_read`, `room_create` | Rooms (`settled` ones too when asked) |
| `kinetic_post` | `room_post` | Say something as the lead, with mentions and `reply_to` |
| `kinetic_decide` | `room_post` of kind `approval.reply` | Approve or deny a request; its room is found from the waiting list |
| `kinetic_mute`, `kinetic_unmute` | `mute`, `unmute` | Refuse a login's or a token's room messages, and lift it |
| `kinetic_token_create`, `kinetic_token_revoke` | `token_create`, `token_revoke` | Make an operator or lead token (shown once; the lead's scope goes as `brain`, which 1.2 reads as lead and 1.1 knows), revoke one |

Roles are the hub's catalog (triage, design, fix, docs, review, verify, benchmark; `kinetic_guide` says
when to use each), lasting ways of working. Whatever belongs to one task goes in its `instructions`, in three parts: Goal, Must not change, Done
when. The hub keeps them private and the agent reads them right after its role's prompt. Work they refer
to (tasks, room messages, items) goes in `context`, which the hub sends as excerpts, never as bare
numbers the agent cannot follow; how much of an issue a writer does is `scope`, a field, never a
`SCOPE:` line. The hub's `notes` say what in the instructions an agent will find hard to use. The lead never makes a role for one task; it proposes one only for
a project's lasting need, and the operators decide.

The lead admits real work only. When agents are free it gives them as many independent backlog items as
they can take (open issues of their projects, by priority, matched to their projects and tools, not
overlapping live drafts), each with a `why`. It never adds work to items already in flight to fill
agents: idle agents are fine. A non-trivial issue gets `triage` (cause, scope, acceptance, paths) before
a `fix`; duplicates are merged at triage and big issues split.

An issue's work stays inside Kinetic as a draft until it is ready. One writer per item; its result is the
draft's next revision, which the project's rules review (`draft.revised`). `kinetic_draft_status` shows
the verdicts, the blockers, the overlaps with other live drafts and the writer rounds left. The lead
gives `fix` again only with a review's findings, and publishes (`kinetic_draft_publish`, with why) once
every required review approves the current revision. When the rounds run out a person decides; when a
decision is a person's (scope, behaviour, compatibility, a stuck draft) the lead asks with
`kinetic_ask`, which reaches their Needs you. A plain message is not a question.

Routine follow-ups are pipeline rules, not assignments by hand: say a review on every revision of a
draft, or audits on every head of a pull request Kinetic opened. The hub opens one task per role and
never the same item, role and head (or revision) twice. Choosing work, exceptions and merges stay the
lead's. It merges only a pull request `kinetic_pr_status` says is `ready_to_merge` and that meets the
project's norms, with its head sha, never with `force` unless the owner said so.

The hub tells the lead when open work waits on what free agents lack (`hub.low`: a toolchain no free node
has, a project nobody free chose). It fixes a task's wrong `requires` (`kinetic_instruct`) or tells the
owner what is missing; it does not make work to fill the agents. Nodes say what their agents can build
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
3. Ask the agent to watch the hub. It is told the intention that watches all of it when it first
   connects; `kinetic_status` gives it again.

The token goes to the hub and nowhere else: it is not in the journal, the prompt or any tool's output.
It serves every machine: it is a module and brings no program.

## Tests

`kinetic.test.ts` runs the kit over the body's real core, from a checkout of the species
(`TENERAL_DIR`, or `../teneral` beside this repository), against a hub of its own (`fake-hub.ts`:
the bus's hello, auth, subscribe with replay and events, the `items`, `results`, `capacity` and `rules` topics (or, as an older hub, refusing `capacity` and `rules` and answering `Unknown tool` for 1.2's `guide`, `draft_status`, `draft_publish` and `ask`, or refusing `rules` only), and MCP's
tools and resources, the projects' issues and pull requests, tasks' private instructions, drafts and questions among them). Nothing in
them reaches a hub. `setup.test.ts` tries the setup's check.
