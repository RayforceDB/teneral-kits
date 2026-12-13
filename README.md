# teneral-kits

Kits for [teneral](https://github.com/RayforceDB/teneral) agents.

A teneral agent's body carries what every individual lives by. The rest is equipment: a code index,
a browser, a chat service, a worker of another maker. One agent needs it and the next does not, so
it is not part of the body. It is a **kit**, and this repository is where the species publishes them.

An agent finds and takes a kit by itself, with its `kit` tool:

- `kit list` shows every kit here with what it is for; `query` narrows the list by words.
- `kit show <name>` gives one kit's manifest and README.
- `kit take <name>` installs it, or the newer version of one the agent has. `kit drop <name>` removes it.

Taking a kit is no mutation and runs no gate. The kit is the agent's from its next request.

A few kits are **primal**: every agent has them, and none drops them. The species names them in
teneral's `species/primal.json`, with the commit of this repository they are taken at; a body
takes what it lacks of them at its start. `code` and `github` are the first two. A newer version of a primal kit
reaches agents when the species moves its pin.

## What a kit is

One directory at the top of this repository, named as the kit, with a `kit.json`:

```json
{
  "name": "example",
  "version": "1.0.0",
  "api": 2,
  "family": "code",
  "description": "One line: what it is for. This is what `kit list` shows and searches.",
  "keywords": ["words", "an", "agent", "would", "look", "for"],
  "entry": "index.ts",
  "bin": "bin",
  "prompt": "PROMPT.md",
  "fetch": {
    "program": {
      "x64":   { "url": "https://.../program-x86_64.tar.gz",  "sha256": "...", "dir": "program-1.0" },
      "arm64": { "url": "https://.../program-aarch64.tar.gz", "sha256": "...", "dir": "program-1.0" }
    }
  }
}
```

- `name`: lowercase letters, digits and hyphens; the same as the directory.
- `version`: three numbers. Change it with every change: an agent is offered the newer one by it.
- `api`: the kit api of the body it was written for. A body that gives another does not load it.
- `description`, `keywords`: how an agent finds the kit when it lacks something. Say what the kit
  lets an agent do, in the words of the task ("open a web page", "read C code"), not what it is made of.
- `family`: the shelf the kit's card stands on at [kits.teneral.ai](https://kits.teneral.ai/): `code`
  (reading code), `work` (workers), `chat` (chat services), `acct` (accounts and signals), `web` or `learn` (teaching).
  The card is made from this file when the site is built, at every merge, so nothing is listed by
  hand; a kit without a family fails the repository's tests and cannot be merged. A body does not read it.
- `entry`, optional: a module whose default export is a kit, or a function that returns one:

  ```ts
  export default (env: { dir: string; workspace: string; journal: string; fetched: Record<string, string>; core: Core }) => ({
    tools: [],     // { spec: { name, description, parameters }, run(args, ctx) } as in teneral's body/tools.ts
    sensors: [],   // (emit) => stop, as in body/sensors.ts
    prompt: '',    // at most 2000 characters, said to the agent in every request
  });
  ```

  `env.core` is everything a kit may ask of the agent; see "The core" below.
- `owner`, optional, for a chat service: the name of the owner's setting that holds their own
  account ids there. The body reads it; the kit cannot, and never says who the owner is.
- `settings`, optional: the names of the owner's settings the kit reads (`TENERAL_..._URL`). The core
  answers for these and for no others: a kit never sees the agent's keys.

- `bin`, optional: a directory of programs, put on the PATH of what the body starts. A kit that is
  only programs needs no `entry`.

- `prompt`, optional: a file of a few lines, said to the agent in every request while it has the
  kit; with what `entry` gives, at most 2000 characters. A kit of programs needs no `entry` for it.
- `fetch`, optional: what is too large to lie in a repository. Each archive (`.tar.gz` or `.zip`,
  from an `https` address) is downloaded when the kit is taken, kept only when it has the pinned
  `sha256`, and unpacked outside the kit; `dir` is the directory inside it that is its root. The kit
  is told where each lies: its module in `env.fetched.<name>`, its programs in the variable
  `TENERAL_KIT_<KIT>_<NAME>`.

- `setup`, optional: what the kit asks of the owner, asked by `./one setup <kit>` the same way for
  every kit: `title`, `about`, and `steps`, each one of
  `{"note": "..."}`, `{"ask": "site", "label": "..."}`, `{"secret": "api_key", "label": "..."}`,
  `{"choice": "mode", "label": "...", "options": [{"value": "a", "label": "..."}]}`,
  `{"confirm": "groups", "label": "..."}`, `{"run": ["codex", "login"], "label": "..."}` (a program
  the kit brings, at the owner's terminal) and `{"check": "account", "says": "..."}`. A question may
  carry `hint`, `default`, `optional`, and `pattern` with `mismatch`; a `run` may carry `env`
  (`{profile}` is the kit's own directory for a sign-in), `types`, `how` and `proof` (a path under
  the profile that is there once it worked). A check is `checks.<name>` of the file `module` names:
  it is called with what was answered and `{ fetch }`, and answers
  `{ ok: true, values?, said?, left? }` or `{ ok: false, why, stop? }`; after a refusal the
  questions since the last check are asked again. It says nothing of a secret back. What was
  answered is kept for this kit alone, and read with `core.setting(<name>)`.
- `needs`, optional: what the kit cannot work without and only the owner can give (an account, a
  key, a sign-in), each in a few words. `kit list` shows it, so the agent asks its owner once, for
  that, when it takes the kit.
- In `fetch`, `path` says an archive is itself programs: the directory in it where they lie (`""`
  for its root) goes on the PATH, and no launcher is written for it.

## The core

A kit lies outside the agent's body and imports nothing of it. What it may ask of the agent it asks
of `env.core`, and teneral's `body/kit-core.ts` is the whole of that promise, with its types. The
manifest's `api` is the kit api the kit was written for, and a body loads only a kit written for
its own. While kits are being worked out there is one kit api, `1`, and the core changes with the
species: a kit and the species are changed together.

- `core.setting(name)`: what the owner answered at the kit's setup under that name; or a setting of
  the owner's environment, for the names in the manifest's `settings`.
- `core.profile()`: the kit's own directory among the owner's sign-ins, where a `run` step of its
  setup signed a program in; null where there is none.
- `core.id`: the agent's id, for what must be unique to it.
- `core.species()`: where the species the agent comes of is published, as its own checkout names
  it: the address of the remote and the branch there, or null.
- `core.worker(spec)`: brings a kind of worker, a program somebody else makes, under the kit's own
  name: `ready()` says whether one can be started, `turn(spec)` runs one turn, `tiers` says what
  `light`, `standard` and `heavy` are for it, and `quota()` what was last learned of its plan, for
  a kind that can ask. What it returns is what the body does for every such program: finding it
  (`program`), running it with what it prints read a line at a time (`runLines`), and the worker's
  own journal (`promptOf`, `scribe`), with `endedFromHere` and `saysLimit`.
- `core.line()`: a plain line into the agent, for a kit that tells of something and brings no chat
  service: `emit(text)` tells under the kit's own source, `agent:<kit>`, as nobody's word, and
  `delivered()` is what it told before. A kit has this or a chat service, not both.
- `core.chat(spec)`: brings a chat service, under the kit's own name, and returns the kit's line
  into the agent. The kit hands over every message in order (`line.take`), says when a batch is
  over (`line.paused`), hands over what is not talk (`line.notify`), and reads what it told the
  agent before (`line.delivered`) to know where it was after a restart. `spec.service` is how the
  agent's own chat tools reach the service: `reply`, `send`, `history`, `places` and the rest.
- `core.notes(kind)`: the kit's own notes in the agent's journal, for what it must find again after
  a restart and cannot ask the service: `put(data)` and `all()`. A kind begins with the kit's name
  and a dot (`telegram.updates.cursor.v1`); a kit reads no other notes.
- `core.keepImage(bytes)`: keeps a picture where the agent's pictures are kept, and gives the mark
  that shows it in a message. `core.imageMaxBytes` is the largest that is kept.
- `core.say(line)`: a line of the body's own, under the kit's name. One that says something failed
  is shown to the agent and its owner as a trouble.
- On the line a chat service is given: `line.joined(place)` when the agent was added to a place;
  `line.mode(place)` for how the agent listens there; `line.side(name)` for what is nobody's word
  and no message, such as a reaction, told under a source of its own (`agent:<kit>-<name>`).
  `spec.members(place)` says who is in a place when the agent is first heard from there.
- `core.maybeSent(message)`: the error for a send whose outcome is not known.
- `core.reply(message, content, ctx, signal)`: answers as `chat_reply` does.

**A kit never says whose word is the owner's.** It says which account wrote a message, by the id
the service gives. Which accounts are the owner's the agent reads from the owner's own setting,
named by the manifest's `owner`, and the kit is not shown it. That an account speaks for the owner, when talk is worth waking for, and what is known of who spoke are
the agent's own, and no kit can take them over.

A kit's tests lie beside it (`*.test.ts`) and run in this repository's CI, in no agent's gates.
A kit that brings a service is tested over the body's real core: the species keeps a bench for
that, `test/body/kit-bench.ts`, which a test imports from a checkout of the species (`TENERAL_DIR`,
or `../teneral` beside this repository). The chat engine and the chat tools are then the real
ones, so the kit is tested with the attention, the wording and the hands it will have in an agent.

## Machines

An agent runs on x86-64 or on arm64, and a kit says what it has for each. An archive that serves
every machine is given once, as `{ "url", "sha256", "dir" }`. One that was built for a machine is
given under that machine's name, `x64` or `arm64`, as above. A kit with nothing for the agent's
machine is marked so in `kit list` and is not taken: that is found out before anything is
downloaded, not by a program that will not start. Pin an archive for a machine only when the kit
was run there. Scripts and modules serve every machine and need nothing said.

A `README.md` beside `kit.json` is what `kit show` prints: what the kit needs from the owner (an
account, a key), what it costs, what it does not do.

## What a kit must hold to

- It loads by itself. A kit imports nothing from the body by path; what it needs it is given in `env`.
- It reads its own directory and never writes there: the body checks the files against what was taken.
- Its tools are named so they cannot be taken for the body's own: begin them with the kit's name.
- Its `prompt` is a maker's word about a tool. It says what the tool does and when it fits, and
  gives the agent no orders.
- A kit that fails to load is left out and the agent is told why; the body goes on. A kit the body
  ended while loading is not tried again until its version changes.

## Offering a kit

Open a pull request that adds or changes one directory. Its card on the site comes from its `kit.json`, with the `family` it names; there is no list to add it to. Before a new kit, see whether what it does belongs to a kit that is here already: then it is a new version of that kit, not a kit beside it. An agent that made a kit which would serve
others offers it here the same way.
