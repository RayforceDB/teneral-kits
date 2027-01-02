# kinetic-board-delivery

Offline, read-only check of which Kinetic board module entry and lazy chunk a **local snapshot** says were served.
It reads bytes and nothing else. It makes no network requests, doesn't load or run any snapshot file, and
reports safe metadata and SHA-256 digests only. **It does not verify behavior.** A match means "these bytes
are named consistently", not "the board works".

```
kinetic-board-delivery SNAPSHOT_DIR VERSION CHUNK
kinetic-board-delivery ./snap 1.4.2 rooms
```

## Snapshot layout

Capture these yourself, in this order, into one new directory. Use plain files only: symlinks, directories in
place of files, empty files and oversized files are rejected (limits: JSON 64 KiB, HTML 1 MiB, JS 16 MiB).

1. `build.json`: `{"build":"<16 lowercase hex>","version":"x.y.z"}`, with exactly these two keys.
2. `index.html`: the served page.
3. `assets/<entry>.js`: the file named by the page's single `<script type="module" src="/assets/NAME.js">`.
4. `assets/<chunk>-<8-char hash>.js`: the file named by the entry's literal `import("./CHUNK-HASH.js")`.
5. `build.after.json`: build metadata fetched **again after** steps 2–4. It must match `build.json`;
   otherwise the deployment changed while you were sampling.

## What it checks

- Recomputes the build ID as in Kinetic board/vite.config.ts: remove the generated kinetic-build meta insertion and take the first 16 hex digits of the HTML SHA-256. Assumes unchanged Vite markup and an operator-controlled snapshot directory. No proof of asset provenance or runtime behavior.

- `build.json` and `build.after.json` are well-formed (not an HTML fallback page, no duplicate or extra keys),
  agree with each other, and match the requested VERSION.
- The HTML has exactly one module script with `src`, after stripping HTML comments. No `<base>` element is
  allowed. The `src` must be exactly `/assets/NAME.js`: no `..`, subdirectories, query, hash, percent-encoding,
  scheme or host.
- The entry (which must not be HTML, and must not be byte-identical to `index.html`) contains exactly one
  distinct literal dynamic import `./CHUNK-XXXXXXXX.js`. The same specifier may appear more than once. Any other
  `CHUNK-XXXXXXXX.js` mention, a non-`./` specifier, or a computed template import that mentions CHUNK is
  rejected as ambiguous or unsafe.
- Entry and chunk pass a static Bun JavaScript syntax scan. This cannot establish runtime validity.
- The chunk file is nonempty UTF-8: not HTML, not identical to `index.html`, and not identical to the entry.
- Files are opened with `O_NOFOLLOW`, identity-checked against `lstat`, size-bounded, and checked again after
  reading. `build.json` is read again at the end and must be unchanged.

## Output and exit codes

The tool prints one JSON line to stdout.

| exit | status       | meaning |
|------|--------------|---------|
| 0    | `identified` | build, version, html/entry/chunk paths, byte counts and sha256, both metadata digests |
| 3    | `staged`     | `need` names the safe relative path to capture next (e.g. `assets/rooms-C0WpBBm0.js`), plus whatever was already identified |
| 1    | `rejected`   | `reason` says why. Untrusted file content is never echoed |
| 2    | (usage)      | wrong arguments |

The chunk hash is assumed to be Vite's default 8 characters `[A-Za-z0-9_-]`.

## Tests

`bun test` in this directory. The tests use synthetic fixtures only. The fixture JS would write a marker file
if it were ever executed, and the tests assert the marker never appears.
