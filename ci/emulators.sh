#!/usr/bin/env bash
# Android emulators on one GitHub-hosted runner, for the nightly workflow.
# Usage: ci/emulators.sh serials|start|ready|install <apk>|mock-gps|collect.
# COUNT is how many (default 2); OUT is the output folder.
set -euo pipefail

SERIALS=()
for i in $(seq 0 $((${COUNT:-2} - 1))); do SERIALS+=("emulator-$((5554 + i * 2))"); done
IMAGE="system-images;android-34;google_apis;x86_64"
OUT=${OUT:?set OUT}
mkdir -p "$OUT"

start() {
	sdkmanager --install emulator "$IMAGE" >/dev/null
	local opts="-no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 2048"
	date +%s >"$OUT/emu-start"
	# API 31+ puts every emulator on the host on one simulated Wi-Fi (netsim), so they see each other.
	for s in "${SERIALS[@]}"; do
		echo no | avdmanager create avd -n "$s" -k "$IMAGE" --force >/dev/null
		nohup emulator "@$s" -port "${s#emulator-}" $opts >"$OUT/$s.log" 2>&1 &
	done
}

ready() {
	local s ip
	for s in "${SERIALS[@]}"; do
		timeout 300 adb -s "$s" wait-for-device
		timeout 300 bash -c "until [ \"\$(adb -s $s shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')\" = 1 ]; do sleep 3; done"
		for _ in $(seq 60); do
			ip=$(timeout 10 adb -s "$s" shell ip -4 -br addr show wlan0 2>/dev/null | awk '{print $3}' | tr -d '\r')
			[ -n "$ip" ] && break
			sleep 3
		done
		[ -n "$ip" ] || { echo "$s has no Wi-Fi address"; return 1; }
		echo "$s booted, wlan0 up"
	done
	echo "all ready $(($(date +%s) - $(cat "$OUT/emu-start"))) s after start"
}

install() {
	local s
	for s in "${SERIALS[@]}"; do adb -s "$s" install -r "$1"; done
}

# The emulator's GNSS HAL can deadlock system_server when GPS stops, and the watchdog
# then restarts Android mid-flow. A test provider in place of gps never touches the HAL.
mock_gps() {
	local s
	for s in "${SERIALS[@]}"; do
		adb -s "$s" shell appops set --uid 2000 android:mock_location allow
		adb -s "$s" shell cmd location providers add-test-provider gps
		adb -s "$s" shell cmd location providers set-test-provider-enabled gps true
	done
	# A test provider only reports when told to.
	nohup bash -c "while true; do for s in ${SERIALS[*]}; do
		timeout 10 adb -s \$s shell cmd location providers set-test-provider-location gps --location 51.5007,-0.1246 --accuracy 5
	done; sleep 2; done" >"$OUT/mock-gps.log" 2>&1 &
}

# Runs after failures too, so every adb call has a timeout: one that waits for a missing device holds the job.
collect() {
	local s
	for s in "${SERIALS[@]}"; do
		timeout 30 adb -s "$s" exec-out screencap -p >"$OUT/final-$s.png" || true
		timeout 60 adb -s "$s" logcat -d >"$OUT/logcat-$s.txt" 2>/dev/null || true
	done
	{ free -m; uptime; } >"$OUT/host.txt"
	grep -h -A3 "WATCHDOG KILLING" "$OUT"/logcat-*.txt >"$OUT/watchdog.txt" || echo "no watchdog kill" >"$OUT/watchdog.txt"
	cat "$OUT/watchdog.txt"
}

case ${1:-} in
serials) (IFS=,; echo "${SERIALS[*]}") ;;
start) start ;;
ready) ready ;;
install) install "$2" ;;
mock-gps) mock_gps ;;
collect) collect ;;
*)
	echo "usage: $0 serials|start|ready|install <apk>|mock-gps|collect" >&2
	exit 2
	;;
esac
