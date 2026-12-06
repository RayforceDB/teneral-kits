# browser

Chromium with no window, for a teneral agent: to read a page that only shows with scripts, fill a
form, or sign in to an account its owner made for it. The agent gets one program, `chromium`.

## What it brings

- **Chromium** itself: the Chrome for Testing build, 158.0.8127.107, as Google publishes it
  (208 MB to download, 431 MB unpacked).
- **What that build needs from the system** and the agent's image does not have: 24 shared
  libraries and their own, from Debian's packages, and one family of fonts, Liberation, so that a
  page has letters (24 MB to download, 65 MB unpacked). `build-system.sh` is how that archive is
  made, in the image the agents run in; `PACKAGES` inside it lists the Debian packages and their
  versions.
- `bin/chromium`, which starts the first with the second, and always with `--no-sandbox`:
  Chromium's own sandbox needs privileges the container is run without, and the container is what
  confines it.

It is for Linux on x86-64, on the image teneral builds (Debian 13). Its two archives are named by
machine in `kit.json`, and only `x64` is there: Chrome for Testing is published for arm64 too, and
the system archive is built for it by the same script run on such a machine, but neither has been
run there, so neither is pinned. An agent on arm64 is told in `kit list` that this kit has nothing for it.

## Using it

    chromium --headless=new --disable-gpu --dump-dom https://example.com
    chromium --headless=new --disable-gpu --screenshot=page.png --window-size=1200,900 https://example.com

To click and type, drive it with `playwright-core` from a script, with `executablePath` set to what
`command -v chromium` prints, and a persistent profile in the directory `browser` beside
`TENERAL_AUTH`. That profile holds what the agent is signed in to: it is as private as the auth
directory.

Chromium writes a few lines about D-Bus to its standard error at every start. There is no bus in
the container and it needs none.

## Signing `gh` in with it

With this browser signed in to github.com as the agent's own account, the agent gives `gh` its
sign-in itself, without its owner:

    GH_CONFIG_DIR=<a scratch directory> gh auth login --hostname github.com --git-protocol https --web </dev/null

prints a one-time code and waits. The agent types the code at `https://github.com/login/device` in
the browser and approves. `gh auth token --hostname github.com`, with the same `GH_CONFIG_DIR`,
then gives the token, which goes among the answers of the kit `github`
(`TENERAL_AUTH/kits/github/settings.json`, mode 600, as `token` in it) straight from that command, never through a message or a line of the agent's. Then the
scratch directory is deleted and `gh auth status` checked.

## What it needs from the owner

Nothing to be taken. An account to sign in to is the owner's to make, and a password or a one-time
code comes from the owner or the agent's own mailbox.
