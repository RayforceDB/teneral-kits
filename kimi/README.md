# kimi

Kimi Code 2.8.1, as Moonshot publishes it on npm (17 MB to download, 57 MB unpacked): the program `kimi` on the PATH. It is JavaScript, run by the `node` of the image, so it serves every machine; its optional clipboard module is not brought.

A worker of another maker, which the agent sets on a task with its `subagent` tool (`who: kimi`). It runs on a plan of its own: the owner signs it in once with `./one setup kimi`, by a one-time code at the maker's page. Until then the agent has the program and cannot use it, and asks its owner for that one thing.

## The worker

Beside the program the kit brings the kind of worker itself, through the body's core
(`core.worker`): what a turn of Kimi Code is told, and what of the lines it prints is the worker's
words, its commands, its cost and its end. The body runs the program and keeps the worker's
journal, the same for every kind. Its profile (`KIMI_CODE_HOME`) is the kit's own directory among the
owner's sign-ins, where `./one setup kimi` signs it in.

It has no tiers. When a turn is refused for a limit of the plan the kind is held for half an hour,
and that is kept in the agent's journal (notes of the kind `kimi.hold.v1`), so that a restart does
not start it again. When the hold ends the program's own usage client is asked once how much of
the plan is left, with no turn of a worker spent on it; a plan that is spent holds the kind for a
day, and the agent is asked what to do with the work that waits.

## Tests

`kimi.test.ts` runs the kit over the body's real core, from a checkout of the species
(`TENERAL_DIR`, or `../teneral` beside this repository), against a stand-in that prints what the
program prints. Nothing in them reaches the maker.
