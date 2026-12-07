# zulip

Zulip as a chat service of a teneral agent: what is said to it in a direct message, and in the
streams its account is subscribed to, reaches it, and it answers where each was said with the
body's own chat tools (`chat_reply`, `chat_send`, `chat_history`, `chat_places`, `chat_edit`,
`chat_react`, `chat_fetch`). A reaction put on a message of the agent's, or on one that addressed
it, is told to it on a line of its own, as nobody's word.

This kit is Zulip's own half only: how its API is asked, what a message, an edit and a reaction
look like, how an answer is routed so that private work never reaches a group. Whose word is the
owner's, when talk is worth waking for and what is known of who spoke are the body's.

Two things listen. A poller asks for the messages after the last it took: its place orders the
messages, keeps each once and finds what was missed while the agent was down. An event queue waits
at the server and rings the moment something is said, changed or taken back. A queue that expires
loses nothing.

With a body that supports directory lookup, `contact` with `service: zulip` and an exact
full display name checks the current visible active members without writing to anyone.
Duplicate names are ambiguous. Membership alone does not grant permission to send.

## Setting it up

The owner connects an account with `./one setup zulip`, at a terminal on their machine: it asks for
the organization's address, the account's e-mail and its API key, and tries them. How far the agent read is in its
journal.

An account becomes the owner's by pairing (`/owner zulip` in their terminal). How the agent
listens in a stream is its own choice, stream by stream. Nothing is read from the environment.

`zulip_reply` and `zulip_history` stay as tools, for the stimuli in a journal that still name them.

It serves every machine: it is a module and brings no program.

## Tests

`zulip.test.ts` and `tools.test.ts` run the kit over the body's real core, from a checkout of the
species (`TENERAL_DIR`, or `../teneral` beside this repository); `compat.ts` makes the listeners as
the tests ask for them. Each test answers the service itself: nothing in them reaches Zulip.
