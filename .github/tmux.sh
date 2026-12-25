#!/bin/bash
# Builds tmux, which spawned workers run in, into the folder $1 from the official releases: GitHub's Intel Macs have none,
# and Homebrew takes over 25 minutes there. New versions: change the names and checksums together.
set -euo pipefail
out=$1 work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
fetch() {
  local archive=${1##*/}
  curl -fsSL --retry 3 --max-time 60 -o "$archive" "$1"
  echo "$2  $archive" | shasum -a 256 -c -
  tar -xzf "$archive"
}
# libevent is linked in, so tmux needs nothing beyond macOS itself.
# Resolve the Xcode tools once instead of going through the launcher for every configure probe.
CC=$(xcrun --find clang)
SDKROOT=$(xcrun --sdk macosx --show-sdk-path)
export CC SDKROOT
# These binaries only run the integration suite. Skip debug info and the expensive optimizer passes.
export CFLAGS="-O1 -g0"
event="$work/libevent-2.1.13-stable"

# The two sets of platform probes can run together. tmux 3.8a only checks for the header
# during configure. Check it here, then compile against the generated headers and link
# the exact static archive after both jobs succeed.
(
  fetch https://github.com/libevent/libevent/releases/download/release-2.1.13-stable/libevent-2.1.13-stable.tar.gz f7e9383b8c0baa81b687e5b5eecc01beefaf1b19b64151d95ed61647fe7a315c
  test -f "$event/include/event2/event.h"
  cd "$event"
  ./configure -q --disable-shared --disable-openssl --disable-samples --disable-libevent-regress \
    --disable-dependency-tracking --disable-gcc-warnings
  make -s include/event2/event-config.h
  make -s -j4 libevent_core.la
) > event.log 2>&1 &
event_pid=$!
(
  fetch https://github.com/tmux/tmux/releases/download/3.8a/tmux-3.8a.tar.gz fabf29af2d69e2760f3d07aed912f281907290a25ec4459e31e4b8cff154d0c9
  cd tmux-3.8a
  ./configure -q --prefix="$out" --disable-utf8proc --disable-jemalloc --disable-dependency-tracking \
    ac_cv_header_event2_event_h=yes LIBEVENT_CORE_CFLAGS="-I$event/include" LIBEVENT_CORE_LIBS="-L$event"
) > tmux.log 2>&1 &
tmux_pid=$!

status=0
wait "$event_pid" || { tail -40 event.log; status=1; }
wait "$tmux_pid" || { tail -40 tmux.log; status=1; }
if [ "$status" != 0 ]; then exit 1; fi
make -C tmux-3.8a -s -j4 install-binPROGRAMS tmux_LDADD="\$(LDADD) $event/.libs/libevent_core.a" \
  > build.log 2>&1 || { tail -40 build.log; exit 1; }
"$out/bin/tmux" -V
