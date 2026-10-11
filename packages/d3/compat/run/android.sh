#!/usr/bin/env bash
# Android emulator probe run with the Debug APK. Override: AVD, ANDROID_APK, WAIT_LOOPS.
# The emulator runs with the host GPU and 3 GB (EMU_GPU, EMU_MEMORY): with `-gpu swiftshader_indirect` and the
# AVD'"'"'s 1.5 GB, Dawn'"'"'s Vulkan adapter creation SEGVs (dawn::native::vulkan::PhysicalDevice) and any route with a
# Canvas kills the app. The probe route has no Canvas, so it would not notice.
# Why this is not just `adb reverse` (see the android-emulator-metro-recipe memory):
#  - the APK bakes in a dev port (react_native_dev_server_port) and an emulator ignores adb reverse,
#    dialing 10.0.2.2:<port>, so the app's debug_http_host preference is pointed at our forwarder;
#  - `expo --localhost` binds only [::1], so a loopback forwarder 127.0.0.1:9414 -> [::1]:9411 bridges IPv4.
. "$(dirname "$0")/common.sh"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ADB="$SDK/platform-tools/adb"
PKG=com.scalabletechnology.fiberexample
AVD="${AVD:-Pixel_5_API_35}"
APK="${ANDROID_APK:-$ROOT/apps/example/android/app/build/outputs/apk/debug/app-debug.apk}"
[ -f "$APK" ] || { echo "no debug APK; run expo run:android or set ANDROID_APK"; exit 2; }
STARTED_EMU=0
trap 'stop_servers; "$ADB" shell am force-stop "$PKG" 2>/dev/null; "$ADB" shell "run-as $PKG rm -f shared_prefs/${PKG}_preferences.xml" 2>/dev/null; [ "$STARTED_EMU" = 1 ] && "$ADB" emu kill >/dev/null 2>&1; true' EXIT
if ! "$ADB" devices | grep -q "emulator-.*device"; then
  "$SDK/emulator/emulator" -avd "$AVD" -no-window -no-audio -no-boot-anim -no-snapshot-save -gpu "${EMU_GPU:-host}" -memory "${EMU_MEMORY:-3072}" >/tmp/emulator.log 2>&1 &
  STARTED_EMU=1
fi
"$ADB" wait-for-device
for i in $(seq 1 150); do [ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 2; done
"$ADB" install -r -t "$APK" >/dev/null || { echo "install failed"; exit 2; }
node -e 'const n=require("net");n.createServer(c=>{const u=n.connect(9411,"::1");c.pipe(u).pipe(c);c.on("error",()=>u.destroy());u.on("error",()=>c.destroy())}).listen(9414,"127.0.0.1")' & FP=$!
start_collector android
start_metro ""
"$ADB" shell am force-stop "$PKG"
printf "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n    <string name=\"debug_http_host\">10.0.2.2:9414</string>\n</map>\n" \
  | "$ADB" shell "run-as $PKG sh -c 'mkdir -p shared_prefs && cat > shared_prefs/${PKG}_preferences.xml'" || { echo "could not write debug_http_host"; exit 2; }
"$ADB" shell am start -a android.intent.action.VIEW -d "fiberexample:///d3-compat" "$PKG" >/dev/null
wait_for_result android "${WAIT_LOOPS:-240}"
"$ADB" exec-out screencap -p >"${SHOT:-/tmp/d3-compat-android.png}" 2>/dev/null
require_result android
