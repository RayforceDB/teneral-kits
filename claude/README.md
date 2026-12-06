# claude

Claude Code 2.1.332, as Anthropic publishes it on npm for Linux (186 MB to download, 384 MB unpacked): the program `claude` on the PATH.

A worker of another maker, which the agent sets on a task with its `subagent` tool (`who: claude`). It runs on a plan of its own: the owner signs it in once with `./one setup claude`, by a one-time code at the maker's page. Until then the agent has the program and cannot use it, and asks its owner for that one thing.

Pinned for x86-64 alone: it was run there and nowhere else.

## The worker

Beside the program the kit brings the kind of worker itself, through the body's core
(`core.worker`): what a turn of Claude Code is told, and what of the lines it prints is the worker's
words, its commands, its cost and its end. The body runs the program and keeps the worker's
journal, the same for every kind. Its profile (`CLAUDE_CONFIG_DIR`) is the kit's own directory among the
owner's sign-ins, where `./one setup claude` signs it in.

The tiers are the model `sonnet` at low effort for `light`, and medium and high effort for the other two; `body/agents.json` is the agent's to say them otherwise.

## Tests

`claude.test.ts` runs the kit over the body's real core, from a checkout of the species
(`TENERAL_DIR`, or `../teneral` beside this repository), against a stand-in that prints what the
program prints. Nothing in them reaches the maker.
