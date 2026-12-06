# telegram

Telegram as a chat service of a teneral agent. The agent is a bot there: what is said to it in a
direct message or a group reaches it, and it answers where each was said with the body's own chat
tools (`chat_reply`, `chat_send`, `chat_edit`, `chat_react`, `chat_fetch`). A reply may carry a
file, or a few choices shown as buttons; a press comes back as the answer of whoever pressed.

This kit is Telegram's own half only: how the Bot API is asked by long polling, what a message and
a press look like, how the agent's Markdown becomes Telegram's HTML. Whose word is the owner's,
when talk is worth waking for and what is known of who spoke are the body's.

## Setting it up

The owner connects a bot with `./one setup chat`, at a terminal on their machine: that writes the
bot's token to `.teneral/telegram.json` in the agent's workspace. An agent with a bot connected and
without this kit takes the kit at its start, with nobody asking, and goes on from where it was:
how far it read and the questions it put are in its journal.

- `TENERAL_TELEGRAM_OWNER_ID`: the owner's own numeric id on Telegram. The body reads it, not the
  kit. Without it an account becomes the owner's by pairing (`/owner telegram` in their terminal).
- `TENERAL_TELEGRAM_AMBIENT`: `0` when group talk that addresses nobody should not wake the agent.
- `TENERAL_TELEGRAM_CREDENTIALS_FILE`: another place for the token file.

## What a bot cannot do

- In a group a bot is sent only what addresses it, unless its owner turned privacy mode off with BotFather.
- The Bot API has no history and no list of chats: the agent has what it was shown.
- One bot is one stream of updates. A second process polling the same bot takes them away from the
  first, so the kit stops listening when the service says another is polling, and says so.

It serves every machine: it is a module and brings no program.

## Tests

`telegram.test.ts` and `tools.test.ts` run the kit over the body's real core, from a checkout of the
species (`TENERAL_DIR`, or `../teneral` beside this repository), against a stand-in for the Bot API
on this machine (`standin.ts`). Nothing in them reaches Telegram.
