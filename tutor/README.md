# tutor

What an agent teaches one person with. The design is in teneral's
`docs/plans/2026-12-13-tutor-design.md`.

Nothing in the engine is about a language. A course is a directory under `courses/`: its map of
topics (`course.json`) and what the voice is told (`briefing.md`). The first is `english-ru`,
English for Russian speakers, levels A1 to B1; `english-uk` is the same map for Ukrainian speakers. Which one a learner follows is the pair of languages they chose when they were met; the owner's setting `course` stands until then.

| File | What it holds |
|---|---|
| `shapes.ts` | A lesson as blocks and an exercise as data, and what is mechanically wrong with one |
| `check.ts` | The verdict on an answer with no model asked: right, wrong, or the tutor's to judge. Imports only the shapes, so the application uses the same file |
| `course.ts` | A course's map: its faults, the order to learn in, what is open to a learner |
| `briefing.ts` | The briefing of a voice call, from the course's template and what the tutor holds of its learner |
| `store.ts` | The learner's observations, habits, answers and standing: tables of the kit's own (`core.db`), asked by queries |
| `make.ts` | Exercises made by one request to the model and solved blind by a second that never saw the keys; only what is solved to its own key is kept |
| `placement.ts` | The test a new learner is placed by, made of the course's pitfalls with no model asked, and the level it gives |
| `index.ts` | The tools: `tutor_observe`, `tutor_habits`, `tutor_briefing`, `tutor_topics`, `tutor_check`, `tutor_lesson`, `tutor_exercises`, `tutor_answer`, `tutor_today`, `tutor_tell` |

A habit is checked again the day after a wrong use, and each right use in a row doubles the wait,
to 64 days. A topic is mastered by right use in free speech on three different days, never by
exercises.

The round is a lesson on a topic, exercises on it, their answers, and a talk where it is used; what
is heard there goes back into what is due. A lesson is written by one request and read through for
mistakes by a second, and is not kept when one is found.

`door.ts` is the door for the service the learner uses. For calls: `GET /briefing` gives the
briefing the tutor last prepared, `POST /call` hands over a call that ended, which is told to the
tutor to review, `POST /recall` finds the learner's earlier words. For the application: `GET
/course` and `GET /placement` (the test, with its key), `POST /meet` (a learner came: their name,
what they want, how long a session, and their answers to the test or a level by their own word),
`GET /today` (what the tutor set with `tutor_today`: its words and the units, each whole), `POST
/answer` (one answer, checked at once, waking nobody), `POST /done` (the session is over: the
tutor is told once what was answered), `GET /path`, `POST /say` and `GET /chat`. The tutor's words
reach the learner by `tutor_tell`. The door is open only where the owner set a port and a key
(`./one setup tutor`). What it gives holds the keys of the exercises: it is for a server, never a
browser.
The kit needs a body whose core gives a kit a database and a request to the model (`core.db`,
`core.model`: teneral #296, #297, #298).

The tests of the tables need a database: a checkout of the species with `core.db` at `TENERAL_DIR`
and the pinned library at `TENERAL_TEST_RAYFORCE`. Without the library they are skipped.

    bun test tutor
