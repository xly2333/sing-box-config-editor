package main

import (
	"os/exec"
	"strings"
	"testing"
)

// Exercise filesystem behavior with a fake binary that never becomes a daemon.
// No system boot directory, real service or device permissions are needed.
func TestAndroidBundleIsolation(t *testing.T) {
	sh := bundleShell(t)
	dir := t.TempDir()
	for _, name := range []string{"ctl.sh", "install.sh"} {
		fixture(t, dir, name, contents(t, "../../box4-bundle/"+name))
	}
	cmd := exec.Command(sh, "-s")
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader(`set -eu
PATH=/usr/bin:/bin
export PATH
base=$(pwd -P)
export BOX_ROOT="$base/box ' with \$ and space///"
export STATE_DIR="$base/shared/"
export BOOT_SCRIPT="$base/boot/start.sh"
export WORK_DIR="$base/work dir"
export BIN="$base/shared/sb-edit"
mkdir -p "$STATE_DIR"
echo private > "$STATE_DIR/keep"
echo not-owned > "$BIN"
chmod 755 "$BIN"
if PID_FILE="$BIN" sh ctl.sh start; then exit 11; fi
sh ctl.sh enable-boot
sh -n "$BOOT_SCRIPT"
sed -n '/^export /p' "$BOOT_SCRIPT" > exports
(
  unset BOX_ROOT STATE_DIR BIN WORK_DIR
  . ./exports
  [ "$BOX_ROOT" = "$base/box ' with \$ and space" ]
  [ "$STATE_DIR" = "$base/shared" ]
  [ "$BIN" = "$base/shared/sb-edit" ]
  [ "$WORK_DIR" = "$base/work dir" ]
)
# A file replaced after install is no longer owned by the controller.
echo replaced > "$BOOT_SCRIPT"
sh ctl.sh uninstall
[ "$(cat "$BOOT_SCRIPT")" = replaced ]
[ -f "$STATE_DIR/keep" ]
[ -f "$BIN" ]
[ ! -e "$STATE_DIR/.sb-edit.owned" ]
# Prepare a runnable but unhealthy upgrade. Old program and ctl must survive.
export STATE_DIR="$base/rollback"
export BIN="$BOX_ROOT/bin/sb-edit"
mkdir -p "$STATE_DIR" "$BOX_ROOT/bin" "$base/package"
printf '%s\n' '#!/bin/sh' 'echo "sb-edit old"' > "$BIN"
chmod 755 "$BIN"
echo '# sb-edit control script for Android Root' > "$STATE_DIR/ctl.sh"
cp ctl.sh package/ctl.sh
printf '%s\n' '#!/bin/sh' 'if [ "$1" = --version ]; then echo "sb-edit test"; exit 0; fi' 'exit 42' > package/sb-edit
if sh ctl.sh install "$base/package" --no-boot; then exit 12; fi
[ "$("$BIN" --version)" = "sb-edit old" ]
grep -Fxq '# sb-edit control script for Android Root' "$STATE_DIR/ctl.sh"
[ ! -e "$STATE_DIR/.sb-edit.lock" ]
[ ! -e "$STATE_DIR/.sb-edit.owned" ]
`)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("bundle integration failed: %v %s", err, out)
	}
	if !strings.Contains(string(out), "已回滚") {
		t.Fatalf("rollback path did not run: %s", out)
	}
}
