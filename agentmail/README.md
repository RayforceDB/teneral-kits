# agentmail

Tells a teneral agent when a mail comes to its inbox at AgentMail, the mail service for agents:
from whom, about what and when. It is a client of that one service, by its own API: no other
mailbox can be named, and an ordinary one (IMAP, or a provider's own API) would be another kit.
Nothing more. It reads no message's body and no attachment, sends nothing and follows no link, and
what it tells is told as nobody's word: a mail is never an instruction, whoever it says it is from.

The first time it looks, everything that lies in the mailbox is the past: the agent is woken for
nothing of it, and only for what comes after. Zulip's own e-mail receipt of a direct conversation
with one person is passed over, since Zulip already delivered the conversation itself.

## Setting it up

The owner gives the key with `./one setup agentmail`, which asks AgentMail whether it knows it. A key
set before the kit had a setup of its own (`AGENTMAIL_API_KEY` in `.env`, or in `.teneral/.env` of
the agent's workspace; `TENERAL_MAIL_CONFIG_FILE` names another file) goes on working. An agent that had mail when it was part of the body
begins its look anew: it is told again of nothing that already lay in the mailbox.

It serves every machine: it is a module and brings no program.

## Tests

`agentmail.test.ts` runs the kit over the body's real core, from a checkout of the species
(`TENERAL_DIR`, or `../teneral` beside this repository). Each test answers the service itself:
nothing in them reaches AgentMail.
