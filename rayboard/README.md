# rayboard

Rayboard as a chat service of a teneral agent: what is said on the board, in channels, direct
conversations and task threads, reaches the agent, and it answers where each was said with the
body's own chat tools (`chat_reply`, `chat_send`, `chat_history`, `chat_places`, `chat_attention`).
What is not talk (a task handed over, a review, a verdict) is told as a notification.

This kit is the board's own half only: how it is asked, what its notifications and addresses look
like, how an answer is posted so that it is never posted twice. Whose word is the owner's, when
talk is worth waking for and what is known of who spoke are the body's.

## Settings

The owner sets these in `.env`; the kit reads no others.

- `TENERAL_RAYBOARD_URL`: the board's origin. `https`, or `http` only for this machine or a private network.
- `TENERAL_RAYBOARD_TOKEN_FILE`: a file with the agent's token there.
- `TENERAL_RAYBOARD_OWNER_ID`: the owner's own account on the board (`u_...`). Without it nobody
  there speaks for the owner until an account is paired.
- `TENERAL_RAYBOARD_CA_FILE`: a certificate authority in PEM, for a board with its own.
- `TENERAL_RAYBOARD_AMBIENT`: `0` when channel talk that addresses nobody should not wake the agent.

The owner sets it up with `./one setup rayboard`: the board's address, the agent's token there, and
the id of their own account. A board configured before the kit had a setup of its own (the settings
above) goes on working, and the agent goes on from where it was: what was delivered is read from
the journal.

It serves every machine: it is a module and brings no program.
