package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestBox4CompleteAssignments(t *testing.T) {
	const original = "  export BYPASS_APPS_LIST=\"a \\\"literal\\\"\\\nb\nc\"  # tail\nZ=1\n"
	next, err := patchAssignment(original, "BYPASS_APPS_LIST", `"new.app"`)
	if err != nil || next != "  export BYPASS_APPS_LIST=\"new.app\"  # tail\nZ=1\n" {
		t.Fatalf("bad span: %q %v", next, err)
	}
	for _, v := range []string{"BYPASS_IPV4=100.0.0.0/8", "BYPASS_IPV4='100.0.0.0/8'", "BYPASS_IPV4=\"100.0.0.0/8\"", "BYPASS_IPV4=\"a\n100.0.0.0/8 100.0.0.0/8\"", "intranet=(\n'100.0.0.0/8' # note\n\"100.0.0.0/8\"\n)"} {
		next, err := rewriteBypass(v+"\n# 100.0.0.0/8\n", func(string) bool { return true })
		if err != nil || !strings.Contains(next, "# 100.0.0.0/8") {
			t.Fatalf("split: %v", err)
		}
		entries, err := scanAssignments(next)
		if err != nil || len(entries) != 1 || entries[0].compound || !strings.Contains(entries[0].value(), splitNet) || hasCGNAT(entries[0].value()) {
			t.Fatalf("invalid assignment %q", next)
		}
		if entries[0].array && len(entries[0].words) != 4 {
			t.Fatal("expected four separate elements")
		}
	}
	for _, bad := range []string{"A='open\nB=1", "A=\"open", "A=( a\nb", "A=1\\"} {
		if _, err := patchAssignment(bad, "B", "0"); err == nil {
			t.Fatal("accepted unclosed assignment")
		}
	}
	for _, v := range []any{"", 2, -1, 0.1, "yes", nil} {
		if _, e := formatValidatedBox4Value("PROXY_IPV6", v); e == nil {
			t.Fatal("accepted invalid boolean")
		}
	}
	for _, v := range []any{"", 4, "+2", "1.5", true} {
		if _, e := formatValidatedBox4Value("PROXY_MODE", v); e == nil {
			t.Fatal("accepted invalid mode")
		}
	}
}
func TestBox4SourcesAndRollback(t *testing.T) {
	root := t.TempDir()
	wd := filepath.Join(root, "sing-box")
	fixture(t, wd, "config.json", "{}")
	a := &appState{workDir: wd, explicitBoxRoot: root}
	first := fixture(t, root, "scripts/tproxy.conf", "PROXY_MODE=1\n")
	second := fixture(t, root, "scripts/box.config", "PROXY_IPV6=true\nAPP_PROXY_ENABLE=true\nAPP_PROXY_MODE=whitelist\nintranet=(\n'100.0.0.0/8'\n)\n")
	m := expect(t, request(a, "/api/box4/extra", nil), 200)
	if m["proxyIpv6"] != float64(1) || m["appProxyMode"] != "whitelist" || m["hasTailscaleCgnatIssue"] != true || detectBox4(wd, root).ProxyMode != "whitelist" {
		t.Fatal("inconsistent merged state")
	}
	const update = "/api/box4/update"
	expect(t, request(a, update, fields{"PROXY_IPV6": 0}), 200)
	if contents(t, first) != "PROXY_MODE=1\n" || !strings.Contains(contents(t, second), "PROXY_IPV6=0") {
		t.Fatal("wrong source")
	}
	shadow := fixture(t, root, "settings.ini", "intranet=('100.0.0.0/8')\n")
	expect(t, request(a, "/api/box4/fix-cgnat", fields{}), 200)
	if !strings.Contains(contents(t, shadow), cgnat8) {
		t.Fatal("shadowed key modified")
	}
	if strings.Contains(contents(t, second), cgnat8) {
		t.Fatal("issue persisted")
	}
	expect(t, request(a, update, fields{"PROXY_MODE": 3}), 500)
	fixture(t, root, "scripts/box.iptables", "exit 2\n")
	expect(t, request(a, update, fields{"PROXY_MODE": 3}), 500)
	if contents(t, first) != "PROXY_MODE=1\n" {
		t.Fatal("Core switch ignored cleanup failure")
	}
	other := t.TempDir()
	fixture(t, other, ".editor-backups", "blocked")
	a.setWorkDir(other)
	expect(t, request(a, update, fields{"PROXY_MODE": 2}), 500)
	if contents(t, first) != "PROXY_MODE=1\n" {
		t.Fatal("box update without backup")
	}
	fixture(t, root, "scripts/box.config", "BAD='open")
	expect(t, request(a, update, fields{"PROXY_MODE": 2}), 400)
}

func TestScopedProcessSelection(t *testing.T) {
	wd, other := t.TempDir(), t.TempDir()
	exe := filepath.Join(wd, "sing-box")
	p := coreProcess{exe: exe, args: []string{"run", "-D", wd, "-c", "config.json"}}
	if !p.belongs(exe, wd, "config.json") || p.belongs(exe, wd, "alt.json") || p.belongs(exe, other, "") || p.belongs(filepath.Join(other, "sing-box"), wd, "") {
		t.Fatal("scope mismatch")
	}
	for _, args := range [][]string{{"run"}, {"run", "-D", wd, "-c", "../other.json"}, {"run", "-D", wd, "-c", "a", "-c", "b"}, {"check", "-D", wd}, {"run", "-c", "config.json"}} {
		p.args = args
		if p.belongs(exe, wd, "") {
			t.Fatal("unverified process selected")
		}
	}
	if chk := checkDiskConfigBeforeStart(wd, "", "missing.json"); chk == nil || chk.OK || chk.Skipped {
		t.Fatal("missing config accepted")
	}
	if controlService(wd, "", "restart", "missing.json").OK || controlService(wd, "", "invalid", "").OK {
		t.Fatal("unexpected success")
	}
	fixture(t, wd, "scripts/box.service", "exit 0\n")
	if controlUnixSvc(filepath.Join(wd, "sing-box"), wd, "restart", "alternative.json").OK {
		t.Fatal("non-default service config accepted")
	}
}

func TestCommandChild(t *testing.T) {
	switch os.Getenv("SBEDIT_TEST_CHILD") {
	case "large":
		fmt.Print(strings.Repeat("x", commandOutputLimit+100))
		os.Exit(0)
	case "hold":
		time.Sleep(3500 * time.Millisecond)
		os.Exit(0)
	case "spawn":
		c := exec.Command(os.Args[0], "-test.run=^TestCommandChild$")
		c.Env = append(os.Environ(), "SBEDIT_TEST_CHILD=hold")
		c.Stdout, c.Stderr = os.Stdout, os.Stderr
		if c.Start() != nil {
			os.Exit(2)
		}
		os.Exit(0)
	}
}
func TestCommandOutputAndWaitDelay(t *testing.T) {
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	t.Setenv("SBEDIT_TEST_CHILD", "large")
	out, err := runCmdTimeout(10*time.Second, "", os.Args[0], "-test.run=^TestCommandChild$")
	if err != nil || len(out) > commandOutputLimit+100 || !strings.Contains(out, "截断") {
		t.Fatalf("output cap %d %v", len(out), err)
	}
	t.Setenv("SBEDIT_TEST_CHILD", "spawn")
	out, err = runCmdTimeout(10*time.Second, "", os.Args[0], "-test.run=^TestCommandChild$")
	if !errors.Is(err, exec.ErrWaitDelay) || !strings.Contains(out, "管道") {
		t.Fatalf("missing WaitDelay diagnostic on %s: %v", runtime.GOOS, err)
	}
}

func TestServiceFailurePaths(t *testing.T) {
	root := t.TempDir()
	wd := filepath.Join(root, "sing-box")
	fixture(t, wd, "config.json", "{}")
	marker := filepath.Join(root, "scripts", "started")
	fixture(t, root, "scripts/box.service", "if [ \"$1\" = start ]; then echo yes > started; exit 0; fi\nexit 3\n")

	if got := controlUnixSvc(wd, root, "restart", "missing.json"); got.OK {
		t.Fatal("missing target restarted service")
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("service started after failed preflight")
	}
	fixture(t, root, "scripts/box.iptables", "echo called > cleanup-ran\nexit 4\n")
	if err := os.Remove(filepath.Join(root, "scripts", "box.service")); err != nil {
		t.Fatal(err)
	}
	if got := controlUnixSvc(wd, root, "recover", ""); got.OK {
		t.Fatal("cleanup failure reported as success")
	}
	if _, err := os.Stat(filepath.Join(root, "scripts", "cleanup-ran")); err != nil {
		t.Fatal("recovery skipped cleanup without service script")
	}
}
