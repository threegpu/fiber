#!/usr/bin/env bash
# Web probe run in a separate Chrome profile (never the working browser). Override: CHROME=/path
. "$(dirname "$0")/common.sh"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PROFILE=$(mktemp -d /tmp/chrome-d3compat.XXXXXX)
trap 'stop_servers; pkill -f "user-data-dir=$PROFILE" 2>/dev/null; sleep 1; rm -rf "$PROFILE"' EXIT
start_collector web
start_metro "--web"
"$CHROME" --user-data-dir="$PROFILE" --no-first-run --no-default-browser-check --new-window "http://localhost:$METRO_PORT/d3-compat" >/dev/null 2>&1 &
wait_for_result web "${WAIT_LOOPS:-210}"
require_result web
