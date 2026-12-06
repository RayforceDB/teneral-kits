# gdrive

Google Drive, Docs and Sheets for the agent, under a Google account of its own: three tools, `drive`, `doc` and `sheet`.

| action | what it does |
| --- | --- |
| `list` | What is in a folder: the one the agent works in, or one inside it. |
| `folder` | The folder of a name, made if it is not there. Asked twice, it is made once. |
| `upload` | Sends a file. One already there under that name with the same content is not sent again; another content under that name is refused unless `replace` is true. What arrived is compared with Drive's own checksum before the link is given. |
| `download` | Fetches a file by its id, compared with Drive's checksum before it is written. |

Uploading is safe to repeat, so after a failure half way (a full Drive, a lost connection) the same
uploads are simply asked again and only what is missing is sent.

## Documents and spreadsheets

`doc` makes a document, reads one and edits it; `sheet` makes a spreadsheet, reads and writes its
cells and formulas, appends rows, and does the rest by Google's own batch requests. Both go through
the servers Google keeps for AI agents (docsmcp.googleapis.com, sheetsmcp.googleapis.com), with the
sign-in `drive` has, and stay within the folder the owner gave.

**Google asks a person before some things are done**, those in what belongs to another account
above all: "This agent wants to read "Orders" from an external user. Do you want to allow this?"
with choices such as once, always for this owner, or no. That question is the owner's. The tool
does nothing, hands the question to the agent with a short mark, and the agent puts it to its
owner; the owner's choice is sent with `action: answer`. Google keeps a question for 7 days and an
"always" for 90. What the account owns itself is worked on with no question, so a folder the agent
made and shared with its owner asks nothing.

Files stay with `drive`, which speaks to Drive's API directly: Google's servers for agents take no
request over 10 MB (a file of some 7 MB) and tell no checksum.

## Setting it up

`./one setup gdrive`, once, by the owner. It asks for:

1. **A client ID and a client secret**, made under the agent's own Google account. Google gives no
   sign-in to a program without them. The setup shows one address of Google's console, its quick
   setup for personal use: everything on that page is chosen already, so it is a tick and a
   button. The client it makes is marked as an AI agent's, works for that one account, and needs
   no consent screen, no publishing and no review by Google.
2. **The sign-in.** The setup shows an address. Open it in a browser where you are logged in to
   Google as the agent's account, allow, and paste back the address the browser ends on (a page at
   127.0.0.1 that cannot be opened: expected, nothing listens there). The setup names the account
   and asks whether it is the agent's own before anything is kept.
3. **The folder to work in**, by its address in Drive, shared with the agent's account as Editor.
   The agent then touches nothing outside it. With none, or the word `all`, it works in the whole of its own Drive.

Run again, it keeps the sign-in when nothing is pasted, so the folder can be changed alone.

What is kept: the client's ID and secret, the sign-in that lasts (a refresh token), the account's
address and the folder, in the kit's answers (`TENERAL_AUTH/kits/gdrive/settings.json`, mode 600).
The agent is never shown them, and none of this passes through a conversation.

The sign-in is for the whole of that account's Drive (Google's `drive` scope): the narrower one
does not reach a folder somebody shared. That is why the account is the agent's own and not yours.

## Tests

`TENERAL_DIR=<a checkout of teneral> bun test ./gdrive/`. Google is answered by the tests
themselves; nothing reaches it.
