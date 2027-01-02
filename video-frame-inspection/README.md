# video-frame-inspection

Look at a **local MP4** without playing it: a timestamped contact sheet of evenly spaced frames, and optionally
a few full-size JPEGs at the times you name. It uses the headless Chromium from the browser kit to decode the
video. That browser only ever talks to a throwaway server on `127.0.0.1`. Nothing is downloaded or installed,
no external request is allowed, and no audio is played.

```
video-frame-inspection VIDEO.mp4 --out NEW_DIR [--samples N] [--tile-width PX] [--frames-at S,S,...]
video-frame-inspection clip.mp4 --out ./clip-frames --samples 24 --frames-at 12.5,61
```

Run it **from a directory where `playwright-core` resolves** (a scratch directory set up as the browser kit
describes). The tool resolves `playwright-core` from the current directory and never installs it: the wrapper
runs `bun --no-install`, so a missing package is an error, never a download. Chromium is whatever `chromium`
is on `PATH`, which is the browser kit's wrapper.

## Input

- One path to a local regular file ending in `.mp4`. URLs, symlinks, directories and empty files are rejected.
- Size-bounded (default 1 GiB, `--max-input-mb`, cap 4 GiB). The first box must be a plausible `ftyp` box
  with a printable major brand.
- The file is opened once with `O_NOFOLLOW` and identity-checked against `lstat`. The server reads only that
  descriptor, and the file is checked again at the end: if its size, mtime or inode changed, the run fails.
- Duration must be finite and no more than 24 h. Video sides must be no more than 16384 px. The file must have
  a picture the browser can decode (Chrome for Testing decodes H.264/AVC, among others).

## How it runs

1. `Bun.serve` on `127.0.0.1`, random port. The only paths served are `/<256-bit random token>/`, a constant
   HTML page with one muted `<video>` and no script, links or images, and `/<token>/v.mp4`, which supports
   single byte ranges so the video can be seeked (each answer is at most 4 MiB). Anything else is 404. The
   server also refuses other methods, a `Host` other than `127.0.0.1:<port>`, cross-site fetch metadata and
   query strings. The page's CSP allows nothing but same-origin media.
2. A fresh, **non-persistent** Chromium (`chromium.launch`, not the kit's signed-in profile) in a new
   context: no downloads, service workers blocked, audio muted, background networking and component updates
   off. Host resolution maps everything but `127.0.0.1` to "not found". A context route aborts every request
   outside the token path, and popups are closed.
3. For each sample it sets `currentTime`, **waits for `seeked`**, and fails on a media error or the per-seek
   timeout. It then reads `currentTime` (the "seeked clock"), draws the video element onto the sheet, and
   labels the tile `#i seek HH:MM:SS.mmm` with that clock. It does not use `requestVideoFrameCallback`: a
   callback armed around a seek can report an earlier frame than the one the canvas draws, so it cannot prove
   which frame was presented.
4. Canvas → JPEG, quality 0.85, lowered to 0.7 and then 0.5 if a file would exceed the per-file cap.
5. Always cleans up, on success, failure, timeout or SIGINT/SIGTERM/SIGHUP. The browser is closed, the server
   stopped and the file descriptor closed. Each step has its own timeout (10 s to close the browser) and is
   awaited even when the run's deadline has passed or it was interrupted. If the run stops waiting for a
   launch that is still in progress, cleanup waits for that launch (up to 35 s) and closes the browser it
   produces. The output directory is tracked as soon as it is created, before its mode is set, and each file
   as soon as it is opened, before any byte is written. On any failure all of them are removed.
6. A cleanup failure is never silent. A browser that won't close, a launch that never settles, or a file or
   directory that can't be removed makes the run fail, and `reason` lists each problem after the original
   error. If the run itself succeeded, its outputs are discarded so a failed exit never leaves partial results.

## Output

`NEW_DIR` must not exist, and its parent must. It is created with mode 700. Files are created exclusively with
mode 600:

- `contact-sheet.jpg`: `N` tiles in a near-square grid, each with a timestamp bar. Samples are at
  `duration·(i+½)/N`. The tile width shrinks until the sheet is at most 8192 px per side and 32 Mpx.
- `frame-NN-seek-<seeked clock>s.jpg`: one per `--frames-at` time (at most 8), at the video's own size, scaled down so
  the longest side is at most `--frame-max` (default 3840, cap 7680).
- `metadata.json`: input name (basename only), size, SHA-256 and ftyp brand; video duration and size; for
  every sample and frame the `requested` time and `seekedCurrentTime` (`video.currentTime` after `seeked`);
  output sizes and digests; counts of refused and blocked requests; elapsed time; a note saying what the times
  mean.

The same JSON, plus `out`, goes to stdout as one line.

Bounds: `--samples` 1..100, `--max-jpeg-mb` (default 16, cap 32) per JPEG, `--max-total-mb` (default 96, cap
256) for all outputs, `--timeout` for the whole run (default 120 s, cap 900), `--seek-timeout` per seek (default
10 s, cap 60).

| exit | meaning |
|------|---------|
| 0    | done (`"status":"done"`) |
| 1    | rejected or failed (`"status":"failed","reason":...`); nothing left behind unless `reason` says what could not be removed |
| 2    | usage |
| 130  | interrupted |

## Limits of what it says

Labels and metadata give the time that was asked for and the media clock after `seeked`. The image is what
Chromium draws for that position, normally the frame covering it. The tool does **not** measure or claim that
frame's own presentation timestamp or decoder index. Files whose duration the browser cannot determine (for
example some fragmented or streaming MP4s) are rejected rather than guessed at. The tool does not inspect or
report audio. It does not judge content.

## Tests

`bun test` in this directory. Everything is synthetic: fake `ftyp` bytes for the input checks, the real
loopback server, and a stub in place of playwright for the runner. The stub tests check requested and seeked
times and labels, outputs, file modes, the routing rule, and cleanup on every failure path. They also cover
browser cleanup after the deadline has passed, a launch that finishes after a timeout or interrupt, surfaced
cleanup failures, a directory whose chmod fails, partial files after a failed write, and the wrapper's
`--no-install`. One more test drives the real browser. Chromium records a 2-second synthetic MP4 from a canvas:
four 0.5 s segments of solid red, green, blue and white. The test samples it, decodes the written JPEGs and
checks that the pixel at each tile's centre, and in the full-size frame, has the colour of the segment its
requested time falls in. That test runs only when `chromium` is on
`PATH` and `playwright-core` resolves from the directory `bun test` is started in; otherwise it is skipped.
