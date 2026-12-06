# code

The command `code`, which `bash` finds on its PATH: questions about source code, answered the same
way whatever the language. `code outline <file>`, `code symbol <name> [path]`, `code definition
<name>`, `code references <name>`, `code search '<pattern>' --lang <language>`, `code diagnostics
<file>`; `code --help` has the rest, and says which of them can be answered now.

It is primal: the species pins it (`species/primal.json` in teneral), every agent has it, and it is
not dropped. An agent reads its own code with it before it changes it.

It is a command and no tool, so it costs nothing in a request until it is used; what the agent is
told of it is `prompt.md`. It brings no program of anybody else's. The programs that answer are
kits of their own, taken when a codebase needs them: `ast-grep` (outline, symbol and search by
syntax), `clangd` (C, by meaning), `rayfall` (the grammar of `.rfl`), `ripgrep` (a faster `grep`).
With none of them it answers what plain `grep` can. Each answer says how sure it is: `exact`,
`syntactic` or `textual`.

## Files

- `bin/code` starts `cli.ts`.
- `code.ts`: the questions, the languages, and how an answer is put together from what the backends say.
- `backends.ts`: ast-grep and ripgrep or grep, each wrapped as a backend.
- `clangd.ts`, `lsp.ts`: clangd for C, started for one question over the language server protocol.

## Tests

`bun test ./code`. They need nothing of the species. Those that run the real programs are skipped
where `ast-grep` and `rg` are not on the PATH.
