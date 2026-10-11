# Shared by web.sh, ios.sh, android.sh. Sourced, not run.
# Each script starts the loopback collector (127.0.0.1:9412) and Metro (9411), opens /d3-compat on
# one platform, waits for ONE probe run, saves probes/runs/<platform>.json, and stops what it started.
# Afterwards: node compat/probes/record.mjs <platform>   (run from packages/d3)
# Never uses ports 8080-8089 on the host.
set -u
ROOT=$(cd "$(dirname "${BASH_SOURCE[1]}")/../../../.." && pwd)
D3="$ROOT/packages/d3"
RUNS="$D3/compat/probes/runs"
METRO_PORT=9411
COLLECT_PORT=9412

stop_listener() { lsof -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null | xargs kill 2>/dev/null; }

start_collector() { # fails fast if a stale collector holds the port, then waits for a fresh result
  lsof -iTCP:$COLLECT_PORT -sTCP:LISTEN >/dev/null 2>&1 && { echo "port $COLLECT_PORT already in use"; exit 2; }
  rm -f "$RUNS/$1.json"
  (cd "$D3" && exec node compat/probes/collect.mjs) & CP=$!
}

start_metro() { # $1 = extra expo args
  (cd "$ROOT/apps/example" && CI=1 exec npx expo start --port $METRO_PORT --localhost $1 >/tmp/metro-d3compat.log 2>&1) &
  local i
  for i in $(seq 1 90); do curl -s -o /dev/null "http://localhost:$METRO_PORT" && return 0; sleep 2; done
  echo "Metro did not come up"; tail -20 /tmp/metro-d3compat.log; exit 2
}

wait_for_result() { # $1 = platform, $2 = loops of 2 s
  local i
  for i in $(seq 1 "$2"); do kill -0 "$CP" 2>/dev/null || break; sleep 2; done
}

require_result() {
  [ -s "$RUNS/$1.json" ] || { echo "no result saved for $1 (collector exited or timed out)"; tail -20 /tmp/metro-d3compat.log; exit 3; }
  echo "saved $RUNS/$1.json"
}

# Never `kill "${X:-0}"`: kill 0 signals the caller's own process group and ends the script mid-cleanup.
stop_servers() {
  local p
  for p in "${CP:-}" "${FP:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  stop_listener $COLLECT_PORT; pkill -f "expo start --port $METRO_PORT" 2>/dev/null; true
}
