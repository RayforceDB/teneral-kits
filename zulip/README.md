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

## Setting it up

The owner connects an account with `./one setup zulip`, at a terminal on their machine: it asks for
the organization's address, the account's e-mail and its API key, and tries them. An account
connected before the kit had a setup of its own (`.teneral/zulip.json` in the agent's workspace)
goes on working; an agent with such an account and without this kit takes the kit at its start, with nobody asking, and goes on from where it was: how far it
read is in its journal.

- `TENERAL_ZULIP_OWNER_ID`: the owner's own numeric user id there. The body reads it, not the kit.
  Without it an account becomes the owner's by pairing (`/owner zulip` in their terminal).
- `TENERAL_ZULIP_AMBIENT`: `0` when stream talk that addresses nobody should not wake the agent.
- `TENERAL_ZULIP_CREDENTIALS_FILE`: another place for the account's file.

`zulip_reply` and `zulip_history` stay as tools, for the stimuli in a journal that still name them.

It serves every machine: it is a module and brings no program.

## Tests

`zulip.test.ts` and `tools.test.ts` run the kit over the body's real core, from a checkout of the
species (`TENERAL_DIR`, or `../teneral` beside this repository); `compat.ts` makes the listeners as
the tests ask for them. Each test answers the service itself: nothing in them reaches Zulip.
