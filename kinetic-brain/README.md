# kinetic-brain

Makes a teneral agent the brain of a [Kinetic](https://github.com/RayforceDB/kinetic) hub: the
coordinator that remembers the hub's projects and decisions, answers `@brain` in its rooms, sets
priorities, notices work that keeps failing, defines roles and decides approval requests. The hub
never depends on it: without a brain the hub hands out work by itself, and people decide on the board.

It needs a token of the hub's, made by whoever runs the hub. With it the agent may do over the hub's
MCP what an operator may: the kit gives it the tools below and leaves out tokens and mutes.

## What the agent hears

One WebSocket to the hub's bus (`wss://HUB/bus/v1`), authenticated with the token and subscribed to
`tasks`, `rooms` and `projects`. Nothing polls. Where it read to is kept in the agent's journal
(`kinetic-brain.cursor.v1`), so after a restart or a lost connection it subscribes with `since` and is
told what happened meanwhile, and nothing twice. The first time it reaches a hub, what lies in the
hub's log is the past: it is told once that it is now the brain, and then only what follows.

Each event is told with the board address of the one thing it concerns. The body starts a turn
for an address only while an intention the agent holds open names it, and sets the event down
quietly otherwise (`kit.quiet.v1`, which the agent may ask its journal for):

| Event | Address | Wakes the agent |
| --- | --- | --- |
| A room message that mentions `@brain`, or answers a message of the brain's | none | always |
| An approval request (`approval.request`, `task.waiting` on a new request) | `https://HUB/waiting` | while it watches approvals |
| A new task (`task.opened`) | `https://HUB/tasks` | while it watches tasks |
| A task that failed twice or was released three times, or was abandoned | `https://HUB/tasks` | while it watches tasks |
| A project joined or left | `https://HUB/projects` | while it watches projects |
| Anything else of one task: started, released once, done, published, cancelled, handed on, its thread, a subtask opened | `https://HUB/t/ID` | while it follows that task |
| Talk in another room, not for the brain | `https://HUB/r/ROOM` | while it follows that room |
| Journal entries, checkpoints, usage, nodes, priorities, the brain's own messages | | never told |

So the brain watches the hub by holding one intention, such as *Coordinate the Kinetic hub: tasks
https://HUB/tasks, approvals https://HUB/waiting, projects https://HUB/projects*, and stops by closing
it. It follows a task or a room it took something on in by naming its address in that intention.
What people and agents say in rooms is told as their words, never as the owner's.

## Tools

| Tool | Hub tool | |
| --- | --- | --- |
| `kinetic_status` | | The connection, the brain's token name, how far the log was read, the addresses |
| `kinetic_tasks` | `tasks_list` | Tasks by state and repository |
| `kinetic_task` | `task_get` | One task, with its thread and a summary of its journal (`full` for all of it) |
| `kinetic_events` | `events_since` | The event log, journal entries counted rather than shown |
| `kinetic_contributors` | `contributors_list` | Contributors, credits and usage |
| `kinetic_usage` | `usage_summary` | Tokens and cost by task, contributor, project or role |
| `kinetic_waiting` | `waiting_list` | Approval requests waiting on a person |
| `kinetic_roles` | `kinetic://roles` | Roles with their prompts |
| `kinetic_role_define`, `kinetic_role_remove` | `role_define`, `role_remove` | Create, change or remove a role |
| `kinetic_prioritize`, `kinetic_cancel`, `kinetic_reopen` | `task_prioritize`, `task_cancel`, `task_reopen` | Steer tasks |
| `kinetic_rooms`, `kinetic_room_read`, `kinetic_room_create` | `rooms_list`, `room_read`, `room_create` | Rooms |
| `kinetic_post` | `room_post` | Say something as the brain, with mentions and `reply_to` |
| `kinetic_decide` | `room_post` of kind `approval.reply` | Approve or deny a request; its room is found from the waiting list |

The reading tools may be called from the agent's scripts; the ones that change the hub or speak may
not. What cannot be taken back (removing a role, cancelling work, approving a risky change) the
kit's prompt puts to the owner first, through the agent's own `intend` (origin `unsure`) and `allowed`.

## Setting it up

1. On the hub's server, make the brain's token. It is printed once:

   ```sh
   kinetic-hub token create brain --config=/etc/kinetic-hub/hub.env
   # or, with Docker:
   docker compose exec hub kinetic-hub token create brain
   ```

   `kinetic-hub token revoke brain` takes it back at any time.
2. Give the agent the kit and the token: `./one setup kinetic-brain`, which takes the kit first when the
   agent has not, asks for the hub's address (`https://...`) and the token, and asks the hub whether
   it knows the token and that it is not an agent's. No restart.
3. Ask the agent to watch the hub. It is told the addresses when it first connects; `kinetic_status`
   gives them again.

The token goes to the hub and nowhere else: it is not in the journal, the prompt or any tool's output.
It serves every machine: it is a module and brings no program.

## Tests

`kinetic.test.ts` runs the kit over the body's real core, from a checkout of the species
(`TENERAL_DIR`, or `../teneral` beside this repository), against a hub of its own (`fake-hub.ts`:
the bus's hello, auth, subscribe with replay and events, and MCP's tools and resources). Nothing in
them reaches a hub. `setup.test.ts` tries the setup's check.
