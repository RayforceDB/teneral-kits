# codex

Codex 0.171.0, as OpenAI publishes it on npm for Linux (172 MB to download, 420 MB unpacked): the program `codex` on the PATH.

A worker of another maker, which the agent sets on a task with its `subagent` tool (`who: codex`). It runs on a plan of its own: the owner signs it in once with `./one setup codex`, by a one-time code at the maker's page. Until then the agent has the program and cannot use it, and asks its owner for that one thing.

Pinned for x86-64 alone: it was run there and nowhere else.

## The worker

Beside the program the kit brings the kind of worker itself, through the body's core
(`core.worker`): what a turn of Codex is told, and what of the lines it prints is the worker's
words, its commands, its cost and its end. The body runs the program and keeps the worker's
journal, the same for every kind. Its profile (`CODEX_HOME`) is the kit's own directory among the
owner's sign-ins, where `./one setup codex` signs it in.

The tiers are `-c model_reasoning_effort` low, medium and high; `body/agents.json` is the agent's to say them otherwise.

## Tests

`codex.test.ts` runs the kit over the body's real core, from a checkout of the species
(`TENERAL_DIR`, or `../teneral` beside this repository), against a stand-in that prints what the
program prints. Nothing in them reaches the maker.
