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
  "bin": "bin"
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
