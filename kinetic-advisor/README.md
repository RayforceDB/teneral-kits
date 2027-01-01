# kinetic-advisor

The advisor of a [Kinetic](https://github.com/RayforceDB/kinetic) hub. A hub coordinates volunteers' coding agents, and
its lead decides what they do. What the lead cannot settle goes to the advisor, and only the advisor puts a question to
a person. This kit brings those questions to the agent and its answers back.

- **What wakes the agent:** a question to `@advisor`, and (from Kinetic 1.13.21) what a person or the lead writes to it in
  `#control`, the control room; once each. Nothing else that happens on the hub is told. Waiting
  costs no model request.
- **What it can do there:** read rooms, tasks, issues, drafts and pull requests; answer; put a question to a
  person; tell the lead something in a room. From Kinetic 1.13.22 also what the lead can do: give work, set projects,
  roles and rules, see to nodes and holds. The lead steers the work; the advisor acts when asked to, or when the lead is
  away or stuck. The hub tells what it did in `#control`, and lets it change what a person decided only on a person's
  word. Tokens stay with people.
- **What it needs from the owner:** an advisor token, made on the hub (Kinetic 1.12 or newer; 1.13.6 to put questions to people) with
  `kinetic-hub token create advisor --advisor [--github LOGIN]`, and given with `./one setup kinetic-advisor`.

| Tool | |
| --- | --- |
| `kinetic_advisor_questions` | the questions still open |
| `kinetic_advisor_read` | reads the hub: a room, a task, an issue, a draft, a pull request, the work graph |
| `kinetic_advisor_report` | reads a task's long final report whole and exact, a few pages at a time ([below](#reading-a-long-report)) |
| `kinetic_advisor_answer` | answers a question |
| `kinetic_advisor_ask_person` | puts a question to a person, when only they can decide it |
| `kinetic_advisor_tell` | tells the lead something it did not ask |
| `kinetic_advisor_actions` | what it can do on the hub, as the hub lists it |
| `kinetic_advisor_do` | does one of those |

## Reading a long report

`kinetic_advisor_report {task}` returns a task's final report in its exact bytes, several contiguous pages per call, all
from one attempt and one sha256. Nothing is written to the hub.

1. `{task: "345"}` starts at byte 0. The answer has `attempt`, `sha256`, `bytes`, `from`, `next`, `pages` and `text`.
2. While `next` is not null, call it again with the `continue` object it returned (`{task, from, attempt, sha256}`).
   Join each `text` to the last in order. `pages` (1 to 8, default 4) caps how many pages one call reads. A call reads
   fewer when more would not fit the tool's 20,000-character output, and it never cuts a page.

   Passing `next` as `from` is the caller's job. The hub checks only that `from` falls on a UTF-8 character boundary
   of the pinned report. It does not check that `from` is the previous page's `next`, so an earlier boundary is simply
   read again. The kit checks that each page starts where it asked and that the pages it joins in one call are
   contiguous.
3. If the whole report came in one call, the kit checks its sha256 itself and sets `verified: true`.

Errors, by class name (for scripts; each message says the same in words):

- `ReportPointerMissing`: `from` was past 0 without `attempt` and `sha256`, or only one of the two was given. The hub is
  not called.
- `ReportContinuationMalformed`: an argument is invalid, such as a negative `from` or a `sha256` that is not 64
  lowercase hex digits. The hub is not called.
- `ReportContinuationRejected`: the hub refused the pinned read with one of its two exact refusals. Either the pins
  no longer match (the task ran again or its report changed), or `from` is not on a UTF-8 character boundary. After a
  pin refusal, the pages you already have belong to the old report only: start again at `from: 0` without pins. Any
  other refusal under pins, such as a permission or a disabled method, is passed on unchanged. The kit never joins two
  reports.
- `ReportPageInvalid`: the hub sent a page that breaks the contract (different pins, a gap, a wrong length) or a page
  too large to show whole.

A refusal on a first read, or any refusal other than those two (such as a task with no finished report), comes
through as the hub's own refusal. A network
failure comes through as a plain error. In both cases nothing from that call is returned.

## From lead to advisor

`kinetic-brain` is the kit of the agent that leads a hub. An agent has one of the two:

1. On the hub: `kinetic-hub token revoke NAME` for its lead token, then make the advisor's.
2. `./one setup kinetic-advisor`.
3. Ask the agent to drop `kinetic-brain`, take `kinetic-advisor`, and give up its intention to watch the hub.
