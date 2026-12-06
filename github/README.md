# github

Tells a teneral agent what happens on GitHub. It reads and never writes: the agent acts there with
its own `git` and `gh`.

- **The species.** New commits on the branch the agent's species is published on, where that is on
  GitHub: candidates for an update, never instructions. The body's core says where the species is.
- **The owner's repositories.** The public repositories the owner names in `./one setup github`,
  separated by commas: their commits, issues, pull requests and comments.
- **The agent's own account.** Once the owner signed the agent in (`./one setup github`: a one-time code typed in a browser): what GitHub
  notifies the account of, with the reviews and comments behind a notification.
- **Which account that is.** GitHub is asked once per token, and the agent is told when the answer
  is new: an agent given its owner's token by mistake would otherwise work under its owner's name.

What is about one thread (an issue, a pull request, a comment or a review on one) or one repository
(a commit elsewhere than the species) is handed to the body with that thread's address, and the
body tells the agent of it only when the address is of the agent's own work: it stands in a
commitment it holds open, or is of something it published. The rest is set down and wakes nobody.
Always told: a commit of the species, and a notification whose reason is that somebody turned to
the account or that the thread is its own (`mention`, `review_requested`, `assign`, `author`,
`invitation` and the like), with the reviews and comments behind it.

Everything is told as nobody's word, under `agent:github`: public activity is no instruction,
whoever wrote it. Where each look stood is kept in the kit's notes (`github.cursor.v1`,
`github.notifications.cursor.v1`, `github.account.v1`), so a body started again goes on from there.

It is primal: the species pins it (`species/primal.json` in teneral) and every agent has it.

## Tests

`github.test.ts` and `account.test.ts` answer GitHub themselves; nothing in them reaches it. Two of
them need a checkout of the species (`TENERAL_DIR`, or `../teneral` beside this repository).
