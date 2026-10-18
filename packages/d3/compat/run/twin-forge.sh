#!/usr/bin/env bash
# Forge check for the web twin record fold: serve the example app on Metro (9411), run test/twin-forge.browser.mjs
# against it in a WebGPU Chrome, stop Metro.
. "$(dirname "$0")/common.sh"
trap 'stop_servers' EXIT
start_metro "--web"
cd "$D3" && node test/twin-forge.browser.mjs --url="http://localhost:$METRO_PORT" "$@"
