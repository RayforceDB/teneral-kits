# zulip

Zulip as a chat service of a teneral agent: what is said to it in a direct message, and in the
streams its account is subscribed to, reaches it, and it answers where each was said with the
body's own chat tools (`chat_reply`, `chat_send`, `chat_history`, `chat_places`, `chat_edit`,
`chat_react`, `chat_fetch`). A reaction put on a message of the agent's, or on one that addressed
it, is told to it on a line of its own, as nobody's word.

This kit is Zulip's own half only: how its API is asked, what a message, an edit and a reaction
look like, how an answer is routed to where its question was asked. Whose word is the
owner's, when talk is worth waking for and what is known of who spoke are the body's.

Two things listen. A poller asks for the messages after the last it took: its place orders the
messages, keeps each once and finds what was missed while the agent was down. An event queue waits
at the server and rings the moment something is said, changed or taken back. A queue that expires
loses nothing.

With a body that supports first-DM lookup, a request searches one exact full
name (case-insensitive) in the configured organization. It uses [Get own
user](https://zulip.com/api/get-own-user) and [Get users](https://zulip.com/api/get-users),
not a message or invitation. Zulip has no full-name filter: the kit reads a fresh
accessible roster without custom fields and returns only matching numeric IDs, exact names and
safe labels. This path requires an active bot sender; visibility alone does not
establish that a human sender may initiate a DM. It refuses uncertain special
accounts, partial responses, and more than eight matches rather than selecting
someone. Lookup does not confirm a recipient or grant permission to send.
For private choice questions, the kit attests a one-to-one route only when a
private message lists exactly the signed-in account and its distinct sender.
A rendered DM label or an incomplete recipient list is not proof.

With a body that supports directory lookup, `contact` with `service: zulip` and an exact
full display name checks the current visible active members without writing to anyone.
Duplicate names are ambiguous. Membership alone does not grant permission to send.

## Sending images or audio

Use the `file` argument of `chat_send` or `chat_reply` with `content` as the caption (up to 9,500
characters). The path can be absolute or relative to the agent's workspace. The kit accepts
regular PNG, JPEG, GIF, WebP, and canonical mono 16-bit PCM WAV files up to 10 MiB, checks their file signatures, and rejects
symbolic links at the file itself.

The kit uploads the attachment to the configured Zulip organization and shares its link in the
message with the caption. Audio is sent as a file link; inline playback depends on the client. A conversation of several people is a shared place, as a
stream's topic is: only a mention addresses the agent there, and a reply goes to the whole conversation. If Zulip does not confirm the message send,
read the conversation back before trying again. An upload can remain in Zulip after a failed send.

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

The required `private-audience.test.ts` exercises `chat_lookup`, selection and delivery
against a real core with Teneral #217. From this repository, with Bun 1.4.4 and a
sibling checkout containing that change, run:

```sh
TENERAL_DIR="$(cd ../offer-first-contact && pwd)" bun test ./zulip
```

When `TENERAL_DIR` is unset, the tests use `../teneral`; it must meet the same
requirement. An older API 2 body can still use the kit: it ignores the optional
lookup hook and private audience metadata. It cannot certify this integration.
