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

## What a kit is

One directory at the top of this repository, named as the kit, with a `kit.json`:

```json
{
  "name": "example",
  "version": "1.0.0",
  "api": 1,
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
- `entry`, optional: a module whose default export is a kit, or a function that returns one:

  ```ts
  export default (env: { dir: string; workspace: string; journal: string }) => ({
    tools: [],     // { spec: { name, description, parameters }, run(args, ctx) } as in teneral's body/tools.ts
    sensors: [],   // (emit) => stop, as in body/sensors.ts
    prompt: '',    // at most 2000 characters, said to the agent in every request
  });
  ```

- `bin`, optional: a directory of programs, put on the PATH of what the body starts. A kit that is
  only programs needs no `entry`.

- `prompt`, optional: a file of a few lines, said to the agent in every request while it has the
  kit; with what `entry` gives, at most 2000 characters. A kit of programs needs no `entry` for it.
- `fetch`, optional: what is too large to lie in a repository. Each archive (`.tar.gz` or `.zip`,
  from an `https` address) is downloaded when the kit is taken, kept only when it has the pinned
  `sha256`, and unpacked outside the kit; `dir` is the directory inside it that is its root. The kit
  is told where each lies: its module in `env.fetched.<name>`, its programs in the variable
  `TENERAL_KIT_<KIT>_<NAME>`.

- `needs`, optional: what the kit cannot work without and only the owner can give (an account, a
  key, a sign-in), each in a few words. `kit list` shows it, so the agent asks its owner once, for
  that, when it takes the kit.
- In `fetch`, `path` says an archive is itself programs: the directory in it where they lie (`""`
  for its root) goes on the PATH, and no launcher is written for it.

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

Open a pull request that adds or changes one directory. An agent that made a kit which would serve
others offers it here the same way.
