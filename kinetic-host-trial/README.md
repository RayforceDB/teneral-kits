# kinetic-host-trial

Offline packaging for a disposable Kinetic database trial. It reads trusted local sources and a pinned library, bundles, and writes one
**new** `tar.gz`. It makes no network requests and does not run the trial or load the library. Installing,
copying or running the archive anywhere is up to you and is not part of this tool.

```
kinetic-host-trial TRIAL.ts librayforce-linux-x64.so SHA256 OUT.tar.gz
```

- `TRIAL.ts`: a trusted TypeScript module you wrote yourself. It exports `async function trial(dir: string): Promise<number>`.
  It may import local modules and packages (for example the Rdb binding). Bun bundles all of them into one file.
- `librayforce-linux-x64.so`: the input must have exactly this file name. It must be a regular file (not a symlink)
  with an ELF64 little-endian header, version 1, type `ET_DYN` and machine x86-64. Only the header is checked.
- `SHA256`: the expected digest of the library, exactly 64 lowercase hex digits. Any mismatch is rejected.
- `OUT.tar.gz`: must not exist yet. It is created with `O_EXCL|O_NOFOLLOW` and never overwritten. If the write
  fails partway, the partial file is removed.

## Archive

The archive has exactly two entries at its root and no directories. Its mtime, uid and gid are all 0, so the
same inputs always produce the same bytes.

| entry            | mode | content |
|------------------|------|---------|
| `run.js`         | 0644 | `launcher.ts` bundled with the trial module (ESM, target Bun, whitespace-minified) |
| `librayforce.so` | 0755 | the pinned library bytes |

Packaging refuses:

- a trial module that doesn't statically export `trial`;
- a detected macro import in the bundled sources. Macros run code at bundle time, and `Bun.build` has no switch to turn them off;
- a bundle that produces any file besides `run.js`;
- a bundle that would embed the trial's directory, the kit directory, the home directory or the working directory.

## Running the archive (`bun run.js DIR`)

Before any trial code is evaluated, the launcher checks:

1. There is exactly one argument.
2. `DIR` is absolute, not `/`, a directory, and equal to its own `realpath`. So there are no symlinks, `.`, `..`,
   doubled or trailing slashes.
3. `DIR/IMPORTING` does not exist in any form.
4. `DIR/CURRENT` is a regular file, not a symlink. It holds a canonical decimal safe integer `N` below Number.MAX_SAFE_INTEGER (no leading zeros,
   sign or spaces) with at most one trailing `\n`.
5. `DIR/gen-N` and `DIR/gen-N/aof` are real directories. `aof/` holds at least one regular file named
   `<digits>.aof`, and no symlinks at all.
6. `librayforce.so` next to `run.js` is a regular file whose SHA-256 still equals the pin.

Only after these checks does it set `KINETIC_RAYFORCE_LIB = import.meta.dir + '/librayforce.so'`. It then
dynamically imports the trial. Bun keeps dynamically imported modules lazy inside the bundle, so top-level code
in the trial and in anything it imports (such as Rdb reading the variable) runs after the variable is set.
Common console methods are muted. Await all work and close handles: the success receipt is emitted at beforeExit. Require both exit zero and exactly one expected receipt. Never use a live database or untrusted code; this is not a sandbox.

| exit | stream | output |
|------|--------|--------|
| 0    | stdout | `{"receipt":"kinetic-host-trial","count":N}`, where N is the trial's non-negative safe-integer result |
| 1    | stderr | `{"receipt":"kinetic-host-trial","error":CODE}` |

`CODE` is one of `usage`, `dir_invalid`, `importing_present`, `current_invalid`, `generation_invalid`, `aof_invalid`,
`lib_invalid`, `trial_invalid`, `trial_failed`, `count_invalid`, `receipt_failed`, `internal`. Errors never include paths, file
contents or exception messages.

Limits: the checks assume an operator-controlled directory. Nothing stops the directory from changing between
the checks and the trial's own access. The trial is trusted code and can still write to stdout or files directly.

## Packager output

`pack.ts` prints one JSON line on stdout:

| exit | meaning |
|------|---------|
| 0    | `packed`: the archive's size and sha256, plus each entry's size and sha256. No paths |
| 1    | `rejected`: a fixed `reason` with no paths or file contents |
| 2    | usage |

## Tests

Run `bun test` in this directory. The tests are synthetic only: the "library" is a 256-byte ELF header stub that
is never loaded, and the trials are dummies that count `.aof` files in fake directories. The tests unpack the
archive with a built-in tar reader and run `run.js` with Bun against those fake directories. They also check
that bundling never runs trial or macro code.
