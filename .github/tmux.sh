#!/bin/bash
# Builds tmux, which spawned workers run in, into the folder $1 from the official releases: GitHub's Intel Macs have none,
# and Homebrew takes over 25 minutes there. New versions: change the names and checksums together.
set -euo pipefail
out=$1 work=$(mktemp -d)
cd "$work"
fetch() { curl -fsSL --retry 3 --max-time 60 -o src.tar.gz "$1"; echo "$2  src.tar.gz" | shasum -a 256 -c -; tar -xzf src.tar.gz; }
fetch https://github.com/libevent/libevent/releases/download/release-2.1.13-stable/libevent-2.1.13-stable.tar.gz f7e9383b8c0baa81b687e5b5eecc01beefaf1b19b64151d95ed61647fe7a315c
fetch https://github.com/tmux/tmux/releases/download/3.8a/tmux-3.8a.tar.gz fabf29af2d69e2760f3d07aed912f281907290a25ec4459e31e4b8cff154d0c9
# libevent is linked in, so tmux needs nothing beyond macOS itself.
(cd libevent-2.1.13-stable && ./configure -q --prefix="$work/libevent" --disable-shared --disable-openssl --disable-samples --disable-libevent-regress && make -s -j4 install) > log 2>&1 || { tail -40 log; exit 1; }
(cd tmux-3.8a && ./configure -q --prefix="$out" --disable-utf8proc --disable-jemalloc LIBEVENT_CORE_CFLAGS="-I$work/libevent/include" LIBEVENT_CORE_LIBS="-L$work/libevent/lib -levent_core" LIBEVENT_CFLAGS="-I$work/libevent/include" LIBEVENT_LIBS="-L$work/libevent/lib -levent" && make -s -j4 install) > log 2>&1 || { tail -40 log; exit 1; }
"$out/bin/tmux" -V
