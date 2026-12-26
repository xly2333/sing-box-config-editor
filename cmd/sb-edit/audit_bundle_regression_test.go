package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func bundleShell(t *testing.T) string {
	t.Helper()
	if sh := os.Getenv("SBEDIT_TEST_SH"); sh != "" {
		return sh
	}
	candidates := make([]string, 0, 8)
	if runtime.GOOS == "windows" {
		// w64devkit often wins PATH lookup but lacks the coreutils used by the
		// bundle tests. Prefer a complete Git for Windows POSIX toolchain.
		if git, err := exec.LookPath("git.exe"); err == nil {
			root := filepath.Dir(filepath.Dir(git))
			candidates = append(candidates, filepath.Join(root, "usr", "bin", "sh.exe"))
		}
		for _, root := range []string{`D:\AI\runtimes\git`, `C:\Program Files\Git`, `C:\Program Files (x86)\Git`} {
			candidates = append(candidates, filepath.Join(root, "usr", "bin", "sh.exe"))
		}
	}
	if sh, err := exec.LookPath("sh"); err == nil {
		candidates = append(candidates, sh)
	}
	seen := map[string]bool{}
	for _, sh := range candidates {
		if sh == "" || seen[strings.ToLower(sh)] {
			continue
		}
		seen[strings.ToLower(sh)] = true
		if _, err := os.Stat(sh); err != nil {
			continue
		}
		if runtime.GOOS != "windows" {
			return sh
		}
		if _, err := os.Stat(filepath.Join(filepath.Dir(sh), "mkdir.exe")); err != nil {
			continue
		}
		probe := exec.Command(sh, "-c", `set -e
PATH=/usr/bin:/bin
export PATH
for tool in mkdir sed cp cat chmod rm sh; do command -v "$tool" >/dev/null; done
mkdir mkdir-check`)
		probe.Dir = t.TempDir()
		if probe.Run() == nil {
			t.Logf("POSIX shell: %s", sh)
			return sh
		}
	}
	t.Skip("POSIX shell with mkdir unavailable, set SBEDIT_TEST_SH to a complete Git Bash sh.exe")
	return ""
}

func TestAuditBundle(t *testing.T) {
	const setup = `set -e
PATH=/usr/bin:/bin
export PATH
base=$(pwd -P)
export BOX_ROOT="$base/custom"
export STATE_DIR="$base/shared"
export WORK_DIR="$base/work"
export BIN="$BOX_ROOT/bin/sb-edit"
export LOG_FILE="$STATE_DIR/editor.log"
export PID_FILE="$STATE_DIR/editor.pid"
export BOOT_SCRIPT="$base/boot.sh"
mkdir -p "$STATE_DIR" "$BOX_ROOT/bin" "$WORK_DIR"
`
	for _, tc := range []struct{ id, check string }{
		{"A06", `echo keep > "$STATE_DIR/unrelated"
# Intercept and reject any recursive remove before it can execute.
printf '%s\n' 'rm() { case "$1" in -*r*) echo unsafe > unsafe; return 1;; esac; command rm "$@"; }' > wrapped
cat ctl.sh >> wrapped
sh wrapped uninstall
[ ! -e unsafe ] && [ -f "$STATE_DIR/unrelated" ]
`},
		{"A42", `cp ctl.sh "$STATE_DIR/ctl.sh"
sh ctl.sh enable-boot
unset BOX_ROOT
getprop(){ echo 1; }
sleep(){ :; }
probe(){ [ "$BOX_ROOT" = "$base/custom" ] && echo ok > ran; }
sed 's/^exec sh /probe /;s/^  sh /  probe /' "$BOOT_SCRIPT" > check
. ./check
[ -f ran ]
`},
		{"A43", `export STATE_DIR="$base/quote ' \$UNSET_VAR///"
mkdir -p "$STATE_DIR"
cp ctl.sh "$STATE_DIR/ctl.sh"
sh ctl.sh enable-boot
sh -n "$BOOT_SCRIPT"
getprop(){ echo 1; }
sleep(){ :; }
probe(){ [ "$1" = "$base/quote ' \$UNSET_VAR/ctl.sh" ] && echo ok > ran; }
sed 's/^exec sh /probe /;s/^  sh /  probe /' "$BOOT_SCRIPT" > check
. ./check
[ -f ran ]
`},
		{"A44-alias", `export BIN="$STATE_DIR/sb-edit"
printf '%s\n' '#!/bin/sh' 'exit 1' > "$BIN"
chmod 755 "$BIN"
sh ctl.sh restart >/dev/null 2>&1 || :
[ -f "$BIN" ]
`},
		{"A44-rollback", `printf '%s\n' '#!/bin/sh' 'echo "sb-edit old"' > "$BIN"
chmod 755 "$BIN"
printf '%s\n' '#!/bin/sh' 'if [ "$1" = --version ]; then echo "sb-edit new"; exit 0; fi' 'exit 42' > "$STATE_DIR/sb-edit"
if sh ctl.sh restart >/dev/null 2>&1; then exit 10; fi
[ "$("$BIN" --version)" = "sb-edit old" ]
[ ! -e "$STATE_DIR/sb-edit" ]
`},
		{"A45", `export BIN="$base/custom-editor"
printf '%s\n' "$$" > "$PID_FILE"
# Only test the identity predicate. Never send a signal.
sed '/^case "\$1" in/,$d' ctl.sh > funcs
. ./funcs
birth(){ echo 123; }
readlink(){ echo "$BIN"; }
tr(){ printf '%s\n' "$BIN" --dir "$WORK_DIR" --box-root "$BOX_ROOT"; }
if command -v running >/dev/null 2>&1; then
  running
  readlink(){ echo "$base/other/custom-editor"; }
  if running; then exit 11; fi
else
  is_running
fi
`},
	} {
		t.Run(tc.id, func(t *testing.T) {
			dir := t.TempDir()
			fixture(t, dir, "ctl.sh", contents(t, "../../box4-bundle/ctl.sh"))
			cmd := exec.Command(bundleShell(t), "-s")
			cmd.Dir = dir
			cmd.Stdin = strings.NewReader(setup + tc.check)
			if err := cmd.Run(); err != nil {
				t.Fatalf("bundle regression: %v", err)
			}
		})
	}
}
