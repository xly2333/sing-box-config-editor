package main

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Exercise the public HTTP boundary so these cases also reproduce against
// pre-fix revisions. Only synthetic fixtures and loopback servers are used.
func TestAuditStorage(t *testing.T) {
	const write = "/api/fs/write"
	const activate = "/api/profiles/activate"
	for _, test := range []struct {
		id, api string
		body    fields
		want    int
	}{
		{"A07", write, fields{"rel": "config.json", "content": "{}", "expectedWorkDir": "wrong"}, 409},
		{"A08", write, fields{"rel": "config.json"}, 400},
		{"A09", write, fields{"rel": "config.json", "content": "{}"}, 500},
		{"D-P0-03", activate, fields{"name": "demo", "forceSkipCheck": true}, 500},
		{"D-P0-05-save", "/api/profiles/save", fields{"name": "demo", "content": "{,}"}, 400},
		{"D-P0-05-activate", activate, fields{"name": "broken", "forceSkipCheck": true}, 422},
		{"D-P0-05-skipped", activate, fields{"name": "demo"}, 409},
	} {
		t.Run(test.id, func(t *testing.T) {
			wd := t.TempDir()
			t.Setenv("PATH", wd)
			cfg := fixture(t, wd, "config.json", `{"old":true}`)
			fixture(t, wd, ".editor-profiles/demo.json", "{}")
			fixture(t, wd, ".editor-profiles/broken.json", "[]")
			fixture(t, wd, ".editor-backups", "not a directory")
			m := expect(t, request(&appState{workDir: wd}, test.api, test.body), test.want)
			if contents(t, cfg) != `{"old":true}` {
				t.Fatal("changed original")
			}
			if test.id == "D-P0-05-skipped" && (m["skipped"] != true || m["needsConfirm"] != true) {
				t.Fatal("missing confirmation")
			}
		})
	}
	t.Run("A10", func(t *testing.T) {
		seen := map[string]bool{}
		for i := 0; i < 1024; i++ {
			s := uniqueBackupStamp()
			if seen[s] {
				t.Fatal("duplicate backup ID")
			}
			seen[s] = true
		}
	})
	t.Run("A46", func(t *testing.T) {
		wd := t.TempDir()
		first := fixture(t, wd, ".editor-profiles/lab.json", "{}")
		second := fixture(t, wd, ".editor-profiles/lab.json.json", "{}")
		expect(t, request(&appState{workDir: wd}, "/api/profiles/delete", fields{"name": "lab.json"}), 200)
		if _, err := os.Stat(first); err != nil {
			t.Fatal("deleted wrong profile")
		}
		if _, err := os.Stat(second); !os.IsNotExist(err) {
			t.Fatal("profile retained")
		}
	})
	t.Run("D-P1-10", TestFailedCheckHasRel)
}

func TestAuditBox(t *testing.T) {
	const update = "/api/box4/update"
	const fix = "/api/box4/fix-cgnat"
	const extra = "/api/box4/extra"
	for _, id := range []string{"A01", "A01-unclosed", "A02", "A11", "A13", "A14", "A15", "A16", "D-P0-03-box"} {
		t.Run(id, func(t *testing.T) {
			root, wd := t.TempDir(), t.TempDir()
			a := &appState{workDir: wd, explicitBoxRoot: root}
			file := func(v string) string { return fixture(t, root, "scripts/tproxy.conf", v) }
			switch id {
			case "A01":
				p := file("  export PROXY_APPS_LIST=\"a\nb\"  # note\nZ=1\n")
				expect(t, request(a, update, fields{"PROXY_APPS_LIST": "new.app"}), 200)
				if contents(t, p) != "  export PROXY_APPS_LIST=\"new.app\"  # note\nZ=1\n" {
					t.Fatal("assignment span")
				}
			case "A01-unclosed":
				p := file("PROXY_APPS_LIST='unfinished\n")
				expect(t, request(a, update, fields{"PROXY_APPS_LIST": "new.app"}), 400)
				if contents(t, p) != "PROXY_APPS_LIST='unfinished\n" {
					t.Fatal("changed malformed source")
				}
			case "A02", "A13":
				v := "100.0.0.0/8"
				if id == "A13" {
					v = "a\n" + v + " " + v
				}
				p := file("BYPASS_IPV4=\"" + v + "\"\n")
				expect(t, request(a, fix, fields{}), 200)
				want := strings.ReplaceAll(v, "100.0.0.0/8", "100.0.0.0/10 100.128.0.0/9")
				if contents(t, p) != "BYPASS_IPV4=\""+want+"\"\n" {
					t.Fatal("invalid scalar or incomplete split")
				}
			case "A11":
				file("PROXY_MODE=1\n")
				a.svcMu.Lock()
				done := make(chan int, 1)
				go func() { done <- request(a, update, fields{"PROXY_MODE": 2}).Code }()
				select {
				case <-done:
					a.svcMu.Unlock()
					t.Fatal("write bypassed service lock")
				case <-time.After(150 * time.Millisecond):
					a.svcMu.Unlock()
				}
				select {
				case status := <-done:
					if status != 200 {
						t.Fatal(status)
					}
				case <-time.After(3 * time.Second):
					t.Fatal("lock not released")
				}
			case "A14":
				file("PROXY_IPV6=true\n")
				if expect(t, request(a, extra, nil), 200)["proxyIpv6"] != float64(1) {
					t.Fatal("IPv6 state lost")
				}
			case "A15":
				p := file("PROXY_MODE=1\n")
				q := fixture(t, root, "scripts/box.config", "APP_PROXY_MODE=whitelist\n")
				expect(t, request(a, update, fields{"APP_PROXY_MODE": "blacklist"}), 200)
				if contents(t, p) != "PROXY_MODE=1\n" || !strings.Contains(contents(t, q), "blacklist") {
					t.Fatal("wrong origin")
				}
			case "A16":
				p := file("PROXY_MODE=2\n")
				fixture(t, root, "scripts/box.tproxy", "exit 9\n")
				expect(t, request(a, update, fields{"PROXY_MODE": 3}), 500)
				if contents(t, p) != "PROXY_MODE=2\n" {
					t.Fatal("mode committed")
				}
			case "D-P0-03-box":
				file("PROXY_MODE=1\n")
				fixture(t, wd, ".editor-backups", "blocked")
				expect(t, request(a, update, fields{"PROXY_MODE": 2}), 500)
			}
		})
	}
}

func TestAuditProcess(t *testing.T) {
	t.Run("A03", func(t *testing.T) {
		t.Setenv("GORACE", "atexit_sleep_ms=0")
		t.Setenv("SBEDIT_TEST_CHILD", "spawn")
		_, err := runCmdTimeout(10*time.Second, "", os.Args[0], "-test.run=^TestCommandChild$")
		if !errors.Is(err, exec.ErrWaitDelay) {
			t.Fatal("missing pipe deadline")
		}
	})
	// Never execute a revision's unscoped kill or system DNS removal in tests.
	t.Run("A17", func(t *testing.T) {
		if strings.Contains(contents(t, "os_windows.go"), `"/IM"`) || strings.Contains(contents(t, "os_unix.go"), `"killall"`) {
			t.Fatal("name-wide kill fallback")
		}
	})
	t.Run("A18", func(t *testing.T) {
		src := contents(t, "control.go")
		if strings.Contains(src, "Namespace -eq '.'") || strings.Contains(src, "-like '*sing-box*'") {
			t.Fatal("unscoped DNS removal")
		}
	})
	t.Run("A20", func(t *testing.T) {
		if c := checkDiskConfigBeforeStart(t.TempDir(), "", "missing.json"); c == nil || c.OK || c.Skipped {
			t.Fatal("preflight skipped on read error")
		}
	})
	for _, id := range []string{"A19", "A21"} {
		t.Run(id, func(t *testing.T) {
			root := t.TempDir()
			wd := filepath.Join(root, "sing-box")
			fixture(t, wd, "alternative.json", "{}")
			fixture(t, root, "scripts/box.service", "echo called > called\nexit 0\n")
			fixture(t, root, "scripts/box.tproxy", "echo failed > failed\nexit 7\n")
			if id == "A19" {
				_ = controlUnixSvc(wd, root, "start", "alternative.json")
				if _, err := os.Stat(filepath.Join(root, "scripts", "called")); !os.IsNotExist(err) {
					t.Fatal("wrong target script invoked")
				}
			} else {
				fixture(t, wd, "sing-box.exe", "fixture")
				fixture(t, wd, "sing-box", "fixture")
				fixture(t, root, "scripts/tproxy.conf", "bin_name=w1a-fake\n")
				fixture(t, root, "bin/w1a-fake.exe", "fixture")
				fixture(t, root, "bin/w1a-fake", "fixture")
				res := controlUnixSvc(wd, root, "stop", "config.json")
				if res.OK {
					t.Fatal("ignored failed proxy stop")
				}
				if _, err := os.Stat(filepath.Join(root, "scripts", "failed")); err != nil {
					t.Fatal("did not attempt proxy cleanup")
				}
			}
		})
	}
}

func TestAuditSubscription(t *testing.T) {
	for _, id := range []string{"A23", "A26", "D-P0-01", "D-P0-03-cache", "A47"} {
		t.Run(id, func(t *testing.T) {
			wd := t.TempDir()
			a := &appState{workDir: wd}
			const api = "/api/sub/fetch"
			const dest = "source/c.json"
			if id == "D-P0-01" {
				fixture(t, wd, "config.json", `{"route":{"rule_set":[{"type":"local","path":"source/c.json"}]}}`)
			}
			if id == "D-P0-03-cache" {
				fixture(t, wd, ".editor-backups", "blocked")
			}
			path := fixture(t, wd, dest, "old")
			begun, release := make(chan struct{}), make(chan struct{})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/slow" {
					close(begun)
					<-release
				}
				fmt.Fprintf(w, "proxies:\n  - {name: %s, type: socks5, server: a, port: 80}\n", r.URL.Path[1:])
				if id == "A26" {
					fmt.Fprintln(w, "  - {name: second, type: socks5, server: b, port: invalid}")
				}
			}))
			defer server.Close()
			body := fields{"url": server.URL + "/new", "savePath": dest}
			if id == "A23" {
				orig := http.DefaultTransport
				tr := orig.(*http.Transport).Clone()
				tr.Proxy = func(*http.Request) (*url.URL, error) { return nil, errors.New("environment proxy invoked") }
				http.DefaultTransport = tr
				defer func() { http.DefaultTransport = orig }()
				expect(t, request(a, api, body), 200)
				return
			}
			if id == "A47" {
				result := make(chan int, 1)
				go func() { result <- request(a, api, fields{"url": server.URL + "/slow", "savePath": dest}).Code }()
				select {
				case <-begun:
				case <-time.After(3 * time.Second):
					close(release)
					t.Fatal("request did not start")
				}
				newer := request(a, api, body)
				close(release)
				if <-result != 409 || newer.Code != 200 || !strings.Contains(contents(t, path), "new") {
					t.Fatal("older fetch committed")
				}
				return
			}
			expect(t, request(a, api, body), map[string]int{"A26": 422, "D-P0-01": 409, "D-P0-03-cache": 500}[id])
			if contents(t, path) != "old" {
				t.Fatal("cache overwritten")
			}
		})
	}
	for _, tc := range []struct{ id, src, match string }{
		{"A25", "proxies:\n  - name: n\n    type: vmess\n    server: h\n    port: 443\n    network: ws\n    ws-opts:\n      headers:\n        Host: cdn\n      path: /expected\n", "/expected"},
		{"A27-D-P1-11", "vless://id@h.invalid?alpn=h2", "alpn"},
		{"A28", "vless://id@h.invalid?type=splithttp", ""},
		{"D-P1-12", "trojan://id@h.invalid?type=ws&path=%2Fa%3Fed%3D128", "max_early_data"},
		{"D-P1-13", `proxies: [{"name": x, "type": socks5, server: a, port: 1}]`, "socks"},
		{"D-P1-14", `{"outbounds":[{"protocol":"socks","settings":{"servers":[{"address":"s","port":80}]}}]}`, "socks"},
		{"D-P1-15", `/*head*/{"servers":[{"server":"s","server_port":"80","method":"none"}],}`, "shadowsocks"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			_, obs := convertSubBody(tc.src)
			if tc.match == "" {
				if len(obs) > 0 {
					t.Fatal("incorrect transport substitution")
				}
				return
			}
			if len(obs) != 1 || !strings.Contains(fmt.Sprint(obs), tc.match) {
				t.Fatal("lost node or connection field")
			}
		})
	}
}
