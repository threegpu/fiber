#!/usr/bin/env bash
# Visit every vendored notebook on one native platform, each in a FRESH app launch (a render error leaves a
# red screen that would hide the next notebook), screenshot it, and read what happened from Metro's log:
# the route's "D3NOTEBOOK {...}" status line says the notebook RAN; an "ERROR [Error: ...]" line in the same
# window says the renderer then failed. Result: compat/corpus/results/native-<platform>.json.
#   Usage: native-notebooks.sh ios|android
# Overrides as in ios.sh / android.sh, plus SECONDS_PER_NOTEBOOK (default 25).
. "$(dirname "$0")/common.sh"
PLATFORM="${1:?usage: native-notebooks.sh ios|android}"
BID=com.scalabletechnology.fiberexample
OUT="$D3/compat/corpus/results"
SHOTS="${SHOTS:-/tmp/d3-native-notebooks-$PLATFORM}"
mkdir -p "$OUT" "$SHOTS"
LOG=/tmp/metro-d3compat.log
mark() { MARK=$(wc -c < "$LOG"); }
window() { tail -c +$((MARK + 1)) "$LOG" | sed 's/\x1b\[[0-9;]*m//g' > "$SHOTS/$1.log"; }
SLUGS=$(node -e 'const m=require(process.argv[1]);console.log(m.notebooks.map(n=>n.name.replace(/^@/,"").replace(/\//g,"__")).join(" "))' "$D3/compat/corpus/manifest.json")
WAIT="${SECONDS_PER_NOTEBOOK:-25}"

case "$PLATFORM" in
ios)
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
    stop_servers; xcrun simctl terminate "$UDID" "$BID" 2>/dev/null
    [ "$WAS_BOOTED" = 0 ] || return 0
    for _ in 1 2 3 4 5; do xcrun simctl shutdown "$UDID" 2>/dev/null; xcrun simctl list devices | grep "$UDID" | grep -q Booted || return 0; sleep 2; done
    echo "WARNING: could not shut down simulator $UDID"
  }
  trap cleanup EXIT
  [ "$WAS_BOOTED" = 1 ] || xcrun simctl boot "$UDID"
  xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1
  xcrun simctl install "$UDID" "$APP" || { echo "install failed"; exit 2; }
  xcrun simctl spawn "$UDID" defaults write "$BID" RCT_jsLocation localhost:$METRO_PORT
  start_metro ""
  xcrun simctl launch "$UDID" "$BID" >/dev/null
  sleep 40   # first bundle build
  for slug in $SLUGS; do
    xcrun simctl terminate "$UDID" "$BID" 2>/dev/null
    mark
    xcrun simctl launch "$UDID" "$BID" >/dev/null
    sleep 12
    xcrun simctl openurl "$UDID" "fiberexample:///d3-notebook?slug=$slug"
    sleep "$WAIT"
    xcrun simctl io "$UDID" screenshot "$SHOTS/$slug.png" >/dev/null 2>&1
    window "$slug"
  done
  ;;
android)
  SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"; ADB="$SDK/platform-tools/adb"
  AVD="${AVD:-Pixel_5_API_35}"
  APK="${ANDROID_APK:-$ROOT/apps/example/android/app/build/outputs/apk/debug/app-debug.apk}"
  [ -f "$APK" ] || { echo "no debug APK; run expo run:android or set ANDROID_APK"; exit 2; }
  STARTED_EMU=0
  cleanup() {
    stop_servers; "$ADB" shell am force-stop "$BID" 2>/dev/null
    "$ADB" shell "run-as $BID rm -f shared_prefs/${BID}_preferences.xml" 2>/dev/null
    [ "$STARTED_EMU" = 1 ] && "$ADB" emu kill >/dev/null 2>&1; true
  }
  trap cleanup EXIT
  if ! "$ADB" devices | grep -q "emulator-.*device"; then
    "$SDK/emulator/emulator" -avd "$AVD" -no-window -no-audio -no-boot-anim -no-snapshot-save -gpu "${EMU_GPU:-host}" -memory "${EMU_MEMORY:-3072}" >/tmp/emulator.log 2>&1 &
    STARTED_EMU=1
  fi
  "$ADB" wait-for-device
  for i in $(seq 1 150); do [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 2; done
  "$ADB" install -r -t "$APK" >/dev/null || { echo "install failed"; exit 2; }
  node -e 'const n=require("net");n.createServer(c=>{const u=n.connect(9411,"::1");c.pipe(u).pipe(c);c.on("error",()=>u.destroy());u.on("error",()=>c.destroy())}).listen(9414,"127.0.0.1")' & FP=$!
  start_metro ""
  "$ADB" shell am force-stop "$BID"
  printf "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n    <string name=\"debug_http_host\">10.0.2.2:9414</string>\n</map>\n" \
    | "$ADB" shell "run-as $BID sh -c 'mkdir -p shared_prefs && cat > shared_prefs/${BID}_preferences.xml'" || { echo "could not write debug_http_host"; exit 2; }
  "$ADB" shell am start -a android.intent.action.VIEW -d "fiberexample:///" "$BID" >/dev/null
  sleep 60   # first bundle build
  for slug in $SLUGS; do
    "$ADB" shell am force-stop "$BID"
    mark
    "$ADB" shell am start -a android.intent.action.VIEW -d "fiberexample:///d3-notebook?slug=$slug" "$BID" >/dev/null
    sleep "$((WAIT + 15))"
    "$ADB" exec-out screencap -p >"$SHOTS/$slug.png" 2>/dev/null
    window "$slug"
  done
  ;;
*) echo "platform must be ios or android"; exit 2 ;;
esac

# One verdict per notebook from its own log window (compat/corpus/native-verdict.mjs, tested). The raw
# windows are kept as evidence next to the result.
mkdir -p "$OUT/native-logs/$PLATFORM"
cp "$SHOTS"/*.log "$OUT/native-logs/$PLATFORM/"
node "$D3/compat/corpus/native-verdict.mjs" "$PLATFORM" "$OUT/native-logs/$PLATFORM" "$OUT/native-$PLATFORM.json" $SLUGS
echo "screenshots in $SHOTS"
