#!/bin/sh
# Builds the archive of what Chrome needs from the system and the image does not have: the shared
# libraries, from Debian's own packages, and one family of fonts. Run as root in the image the
# agents run in; writes /out/chromium-system.tar.gz.
set -eu
PACKAGES="libglib2.0-0t64 libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libdbus-1-3 libcups2t64 libxcb1 libxkbcommon0 libasound2t64 libgbm1 libx11-6 libxext6 libcairo2 libpango-1.0-0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libatspi2.0-0t64 fonts-liberation"
LIB=/usr/lib/x86_64-linux-gnu
find $LIB /usr/share/fonts \( -type f -o -type l \) 2>/dev/null | sort > /tmp/before
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $PACKAGES >/dev/null
find $LIB /usr/share/fonts \( -type f -o -type l \) | sort > /tmp/after
rm -rf /tmp/sys && mkdir -p /tmp/sys/chromium-system/lib /tmp/sys/chromium-system/fonts
comm -13 /tmp/before /tmp/after | while read -r f; do
  case "$f" in
    $LIB/*.so*) case "${f#$LIB/}" in */*) ;; *) cp -a "$f" /tmp/sys/chromium-system/lib/ ;; esac ;;
    $LIB/nss/*) mkdir -p /tmp/sys/chromium-system/lib/nss && cp -a "$f" /tmp/sys/chromium-system/lib/nss/ ;;
    /usr/share/fonts/*) cp -a "$f" /tmp/sys/chromium-system/fonts/ ;;
  esac
done
dpkg-query -W -f='${Package} ${Version}\n' $PACKAGES > /tmp/sys/chromium-system/PACKAGES
. /etc/os-release; echo "$PRETTY_NAME" > /tmp/sys/chromium-system/BUILT-ON
tar --sort=name --mtime='2026-01-01 00:00Z' --owner=0 --group=0 --numeric-owner -C /tmp/sys -czf /out/chromium-system.tar.gz chromium-system
