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
| `kinetic_advisor_ask_person` | puts a question to a person, when only they can decide it. First name what depends on their decision (`blocked`) and what can proceed under existing holds (`independent`, or why nothing can). These two fields stay local; no assignment or extra message is sent. |
| `kinetic_advisor_tell` | tells the lead something it did not ask |
| `kinetic_advisor_actions` | what it can do on the hub, as the hub lists it |
| `kinetic_advisor_do` | does one of those |

## Answering a question

`kinetic_advisor_answer {question, text}` makes two calls: it reads the open questions with `advice_wanted`, then it
posts the answer with `room_post` in the question's room. It makes no other calls, and it never retries either one.

- **Not listed (`QuestionUnlisted`).** The question is not in the list the hub sends back, so nothing is posted. This
  only means the question is not listed now. It does not prove the question was answered or withdrawn. For example, a
  mention in `#control` leaves the list as soon as the advisor posts anything later in that room. The message says that
  no answer was sent and points to the room's history (`kinetic_advisor_read room_read`). It never suggests posting
  again.
- **Unreadable entries.** The list may hold entries the kit cannot read: no integer `question`, no non-empty `room`, no
  `text`, or `options` that is not a list. If the question is not among the readable entries, the kit cannot tell
  whether it is open, and the message says so. The readable entries still work: they can be answered, and the sensor
  still reports each one to the agent. The sensor says once how many it could not read, and
  `kinetic_advisor_questions` adds a note that its list is incomplete.
- **Malformed reply (`AdviceMalformed`).** The reply to `advice_wanted` is not an object with a `questions` array. It is
  never treated as an empty list, and nothing is posted.
- **Transport failures.** The hub cannot be reached, or it replies with 429, 5xx, or a 4xx whose body looks like
  success rather than an error. These are failures even if the body holds a valid-looking list. They are passed on as
  they are, never as "not listed". A failed `room_post` is not repeated, and it may still have been delivered.
- **Refusals.** If the hub refuses either call, its refusal is passed on and never reported as answered. A refusal is
  a tool error (`isError`) or an explicit JSON-RPC `error` body on a 2xx or 4xx (other than 429). A 401 always means
  the hub does not know the token.
- **Pacing.** Whenever the list is not empty, the sensor rests between polls, even if it cannot read any of the
  entries. The hub answers a long poll at once while its list is not empty, so without the rest the sensor would
  loop without pause.

The two calls are not atomic. Between the lookup and the post, someone else can answer the question, or the hub can
withdraw it. The hub alone decides what it accepts.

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
