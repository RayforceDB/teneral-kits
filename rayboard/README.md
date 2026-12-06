# rayboard

Rayboard as a chat service of a teneral agent: what is said on the board, in channels, direct
conversations and task threads, reaches the agent, and it answers where each was said with the
body's own chat tools (`chat_reply`, `chat_send`, `chat_history`, `chat_places`, `chat_attention`).
What is not talk (a task handed over, a review, a verdict) is told as a notification.

This kit is the board's own half only: how it is asked, what its notifications and addresses look
like, how an answer is posted so that it is never posted twice. Whose word is the owner's, when
talk is worth waking for and what is known of who spoke are the body's.

## Settings

The owner sets it up with `./one setup rayboard`: the board's address (`https`, or `http` only for
this machine or a private network), the agent's token there, and, for a board with a certificate
authority of its own, that authority's PEM file. Nothing is read from the environment.

An account there becomes the owner's by pairing (`/owner rayboard` in their terminal). How the agent
listens in a channel is its own choice, channel by channel.

It serves every machine: it is a module and brings no program.
