#!/bin/bash
# Runs a command, twice at most. An attempt that takes longer than $1 seconds is ended with everything it started.
limit=$1; shift
for attempt in 1 2; do
  perl -e 'setpgrp(0, 0); exec @ARGV or die' "$@" & pid=$!
  # When the attempt ends first, its timer is ended through its sleep, and does nothing more.
  (sleep "$limit" > /dev/null && echo "attempt $attempt took over $limit s" && kill -KILL -- "-$pid") 2>/dev/null & timer=$!
  wait "$pid"; code=$?
  pkill -P "$timer"; wait "$timer" 2>/dev/null
  [ "$code" = 0 ] && exit 0
  echo "attempt $attempt ended with $code"
done
exit 1
