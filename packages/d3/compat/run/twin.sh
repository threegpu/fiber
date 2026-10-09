#!/usr/bin/env bash
# Twin gate for the vendored notebooks: serve the example app on Metro (9411), run compat/corpus/twin.mjs
# against it in a WebGPU Chrome, stop Metro. Args are passed through (--only=, --json=, --allow-failures).
. "$(dirname "$0")/common.sh"
trap 'stop_servers' EXIT
start_metro "--web"
cd "$D3" && node compat/corpus/twin.mjs --url="http://localhost:$METRO_PORT" "$@"
