package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestHTTPContractEdges(t *testing.T) {
	wd, root := t.TempDir(), t.TempDir()
	fixture(t, root, "scripts/tproxy.conf", "PROXY_IPV6=unknown\nPROXY_MODE=\n")
	a := &appState{workDir: wd, explicitBoxRoot: root}
	view := expect(t, request(a, "/api/box4/extra", nil), 200)
	for _, key := range []string{"proxyIpv6", "proxyMode", "perfMode", "blockQuic", "appProxyEnable"} {
		if _, ok := view[key]; ok {
			t.Errorf("optional field %s should be absent", key)
		}
	}
	for _, tc := range []struct {
		path string
		body any
		code int
	}{
		{"/api/env/workdir", fields{}, 400},
		{"/api/fs/read", nil, 400},
		{"/api/fs/write", fields{"rel": "../x", "content": "{}"}, 400},
		{"/api/core/check", fields{"content": nil}, 400},
		{"/api/profiles/save", fields{"content": "{}"}, 400},
		{"/api/profiles/activate", fields{"name": "missing"}, 404},
		{"/api/profiles/delete", fields{"name": "../x"}, 400},
		{"/api/profiles/rename", fields{"from": "x"}, 400},
		{"/api/box4/update", fields{"PROXY_IPV6": nil}, 400},
		{"/api/service", fields{"action": "invalid"}, 400},
		{"/api/fs/write", fields{"expectedWorkDir": 123}, 400},
		{"/api/fs/write", fields{"expectedWorkDir": nil}, 409},
	} {
		t.Run(strings.TrimPrefix(tc.path, "/api/"), func(t *testing.T) {
			m := expect(t, request(a, tc.path, tc.body), tc.code)
			if m["ok"] != false || m["error"] == nil {
				t.Fatal("expected ok=false and error")
			}
		})
	}
	w := httptest.NewRecorder()
	a.handleAPI(w, httptest.NewRequest("POST", "http://127.0.0.1/api/box4/update", strings.NewReader("null")))
	if w.Code != 400 {
		t.Error("accepted null payload")
	}
}

func TestConcurrentFetchRevalidation(t *testing.T) {
	for _, change := range []string{"rule", "workspace"} {
		t.Run(change, func(t *testing.T) {
			wd := t.TempDir()
			a := &appState{workDir: wd}
			const rel = "source/cache.json"
			file := fixture(t, wd, rel, "old")
			next := fields{"workDir": t.TempDir()}
			path := "/api/env/workdir"
			if change == "rule" {
				path = "/api/fs/write"
				next = fields{"rel": "config.json", "content": `{"route":{"rule_set":[{"tag":"cache","type":"local","path":"source/{tag}.json"}]}}`}
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if request(a, path, next).Code != 200 {
					w.WriteHeader(404)
					return
				}
				w.Write([]byte(`[{"type":"socks","server":"host.invalid","server_port":1080}]`))
			}))
			defer server.Close()
			expect(t, request(a, "/api/sub/fetch", fields{"url": server.URL, "savePath": rel, "expectedWorkDir": wd}), 409)
			if contents(t, file) != "old" {
				t.Fatal("late write escaped revalidation")
			}
		})
	}
}

func TestScopedChildIdentity(t *testing.T) {
	if os.PathSeparator == '/' {
		if _, err := os.Stat("/proc/self/exe"); err != nil {
			t.Skip("requires procfs")
		}
	}
	if os.Getenv("W1A_CHILD") == "yes" {
		time.Sleep(12 * time.Second)
		return
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	wd := filepath.Join(t.TempDir(), "workspace with spaces")
	if err = os.Mkdir(wd, 0700); err != nil {
		t.Fatal(err)
	}
	child := exec.Command(exe, "-test.run=^TestScopedChildIdentity$", "--", "run", "-D", wd, "-c", "config.json")
	child.Dir = wd
	child.Env = append(os.Environ(), "W1A_CHILD=yes")
	if err = child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = child.Process.Kill(); _ = child.Wait() }()
	ps, err := listCoreProcesses(filepath.Base(exe))
	if err != nil {
		t.Fatal("process enumeration failed", err)
	}
	for _, p := range ps {
		if p.pid != child.Process.Pid {
			continue
		}
		if !p.belongs(exe, wd, "config.json") || p.belongs(exe, wd, "other.json") || p.belongs(exe, t.TempDir(), "") {
			t.Fatal("process scope mismatch")
		}
		stale := p
		stale.started -= 10000000
		if err := stopCore(stale); err == nil {
			t.Fatal("accepted stale birth time")
		}
		if err := stopCore(p); err != nil {
			t.Fatal("could not stop own test child", err)
		}
		return
	}
	t.Fatal("test child was not found")
}

func TestBundleDeclaredFiles(t *testing.T) {
	// Verify a successful removal separately from the altered-boot-file case.
	dir := t.TempDir()
	fixture(t, dir, "ctl.sh", contents(t, "../../box4-bundle/ctl.sh"))
	cmd := exec.Command(bundleShell(t), "-s")
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader(`set -e
PATH=/usr/bin:/bin
export PATH
export BOX_ROOT="$(pwd -P)/box" BOOT_SCRIPT="$(pwd -P)/boot.sh"
export STATE_DIR="$BOX_ROOT/sbedit"
export BIN="$BOX_ROOT/bin/sb-edit"
export WORK_DIR="$BOX_ROOT/sing-box"
export PID_FILE="$STATE_DIR/editor.pid" LOG_FILE="$STATE_DIR/editor.log"
sh ctl.sh enable-boot
[ -f "$BOOT_SCRIPT" ]
sh ctl.sh uninstall
[ ! -e "$BOOT_SCRIPT" ]
[ ! -d "$STATE_DIR" ]
`)
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
}

func TestCacheRuleAliasing(t *testing.T) {
	wd := t.TempDir()
	fixture(t, wd, "config.json", `{"route":{"rule_set":[{"type":"local","tag":[],"path":"source/keep.json"}]}}`)
	if protectedCache(wd, filepath.Join(wd, "source", "keep.json")) == nil {
		t.Fatal("literal path ignored on empty tag list")
	}
}
