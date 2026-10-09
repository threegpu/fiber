#!/usr/bin/env bash
# iOS simulator probe run with the Debug app. Override: IOS_UDID, IOS_APP, WAIT_LOOPS.
#   Default device: the first "iPhone 18 Pro" simulator. Default app: the newest Debug build of
#   this checkout's apps/example in DerivedData (build it once with `expo run:ios`).
. "$(dirname "$0")/common.sh"
BID=com.scalabletechnology.fiberexample
UDID="${IOS_UDID:-$(xcrun simctl list devices available | grep -m1 'iPhone 18 Pro (' | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/')}"
[ -n "$UDID" ] || { echo "no iPhone 18 Pro simulator; set IOS_UDID"; exit 2; }
APP="${IOS_APP:-}"
if [ -z "$APP" ]; then
  for d in $(ls -td "$HOME"/Library/Developer/Xcode/DerivedData/fiberexample-*); do
    [ "$(/usr/libexec/PlistBuddy -c 'Print :WorkspacePath' "$d/info.plist" 2>/dev/null)" = "$ROOT/apps/example/ios/fiberexample.xcworkspace" ] \
      && APP="$d/Build/Products/Debug-iphonesimulator/fiberexample.app" && break
  done
fi
[ -d "$APP" ] || { echo "no Debug build for this checkout; run expo run:ios or set IOS_APP"; exit 2; }
WAS_BOOTED=0; xcrun simctl list devices | grep "$UDID" | grep -q Booted && WAS_BOOTED=1
cleanup() {
  stop_servers
  xcrun simctl terminate "$UDID" "$BID" 2>/dev/null
  [ "$WAS_BOOTED" = 0 ] || return 0
  for _ in 1 2 3 4 5; do # shutdown can race the app's exit; retry, and say so if it never takes
    xcrun simctl shutdown "$UDID" 2>/dev/null; xcrun simctl list devices | grep "$UDID" | grep -q Booted || return 0; sleep 2
  done
  echo "WARNING: could not shut down simulator $UDID"
}
trap cleanup EXIT
[ "$WAS_BOOTED" = 1 ] || xcrun simctl boot "$UDID"
xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1
xcrun simctl install "$UDID" "$APP" || { echo "install failed"; exit 2; }
xcrun simctl spawn "$UDID" defaults write "$BID" RCT_jsLocation localhost:$METRO_PORT
start_collector ios
start_metro ""
xcrun simctl launch "$UDID" "$BID" >/dev/null
sleep 40
xcrun simctl openurl "$UDID" fiberexample:///d3-compat
wait_for_result ios "${WAIT_LOOPS:-240}"
xcrun simctl io "$UDID" screenshot "${SHOT:-/tmp/d3-compat-ios.png}" >/dev/null 2>&1
require_result ios
