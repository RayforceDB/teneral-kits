# kinetic-advisor

The advisor of a [Kinetic](https://github.com/RayforceDB/kinetic) hub. A hub coordinates volunteers' coding agents, and
its lead decides what they do. What the lead cannot settle goes to the advisor, and only the advisor puts a question to
a person. This kit brings those questions to the agent and its answers back.

- **What wakes the agent:** a question to `@advisor`, and (from Kinetic 1.13.20) what a person or the lead writes to it in
  `#advisor`, the room of the lead and the advisor; once each. Nothing else that happens on the hub is told. Waiting
  costs no model request.
- **What it can do there:** read rooms, tasks, issues, drafts and pull requests; answer; put a question to a
  person; tell the lead something in a room. The hub refuses an advisor token everything else.
- **What it needs from the owner:** an advisor token, made on the hub (Kinetic 1.12 or newer; 1.13.6 to put questions to people) with
  `kinetic-hub token create advisor --advisor [--github LOGIN]`, and given with `./one setup kinetic-advisor`.

| Tool | |
| --- | --- |
| `kinetic_advisor_questions` | the questions still open |
| `kinetic_advisor_read` | reads the hub: a room, a task, an issue, a draft, a pull request, the work graph |
| `kinetic_advisor_answer` | answers a question |
| `kinetic_advisor_ask_person` | puts a question to a person, when only they can decide it |
| `kinetic_advisor_tell` | tells the lead something it did not ask |

## From lead to advisor

`kinetic-brain` is the kit of the agent that leads a hub. An agent has one of the two:

1. On the hub: `kinetic-hub token revoke NAME` for its lead token, then make the advisor's.
2. `./one setup kinetic-advisor`.
3. Ask the agent to drop `kinetic-brain`, take `kinetic-advisor`, and give up its intention to watch the hub.
