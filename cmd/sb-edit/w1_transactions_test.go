package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDelayedCacheWriteGuards(t *testing.T) {
	for _, change := range []string{"manual", "profile", "box4", "A-B-A", "unrelated", "newer-fetch"} {
		t.Run(change, func(t *testing.T) {
			wd, other := t.TempDir(), t.TempDir()
			a := &appState{workDir: wd, explicitBoxRoot: wd}
			t.Setenv("PATH", wd)
			rel, old := "source/cache.json", "before"
			if change == "box4" {
				rel, old = "scripts/tproxy.conf", "PROXY_MODE=1\n"
			}
			file := fixture(t, wd, rel, old)
			entered, release := make(chan struct{}), make(chan struct{})
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/slow" {
					close(entered)
					<-release
				}
				fmt.Fprintf(w, `[{"type":"socks","tag":%q,"server":"host.invalid","server_port":1080}]`, r.URL.Path)
			}))
			defer srv.Close()
			defer func() {
				select {
				case <-release:
				default:
					close(release)
				}
			}()
			fetch := func(path string) *httptest.ResponseRecorder {
				return request(a, "/api/sub/fetch", fields{"url": srv.URL + path, "savePath": "./" + rel, "expectedWorkDir": wd, "proxyUrl": "direct"})
			}
			done := make(chan *httptest.ResponseRecorder, 1)
			go func() { done <- fetch("/slow") }()
			select {
			case <-entered:
			case <-time.After(5 * time.Second):
				t.Fatal("fetch did not reach test server")
			}
			switch change {
			case "manual":
				expect(t, request(a, "/api/fs/write", fields{"rel": `source\cache.json`, "content": "manual"}), 200)
			case "profile":
				fixture(t, wd, ".editor-profiles/selected.json", `{"selected":true}`)
				expect(t, request(a, "/api/profiles/activate", fields{"name": "selected", "targetConfig": rel, "forceSkipCheck": true}), 200)
			case "box4":
				expect(t, request(a, "/api/box4/update", fields{"PROXY_MODE": 2}), 200)
			case "A-B-A":
				expect(t, request(a, "/api/env/workdir", fields{"workDir": other}, wd), 200)
				expect(t, request(a, "/api/env/workdir", fields{"workDir": wd}, other), 200)
			case "newer-fetch":
				expect(t, fetch("/newest"), 200)
			case "unrelated":
				expect(t, request(a, "/api/fs/write", fields{"rel": "source/other.json", "content": "other"}), 200)
			}
			before := contents(t, file)
			if change != "unrelated" && change != "A-B-A" && before == old {
				t.Fatal("newer write did not take effect")
			}
			backups := func() int {
				v := expect(t, request(a, "/api/backups", nil), 200)
				return len(v["backups"].([]any))
			}
			count := backups()
			close(release)
			w := <-done
			if change == "unrelated" {
				expect(t, w, 200)
				if !strings.Contains(contents(t, file), "/slow") {
					t.Fatal("unrelated write blocked cache")
				}
			} else if v := expect(t, w, 409); v["code"] != "STALE_WRITE" || contents(t, file) != before || backups() != count {
				t.Fatal("stale write lacked conflict code or modified disk")
			}
			if len(a.fetches) != 0 {
				t.Fatal("leaked reservation")
			}
		})
	}
}

func seedFutureBackups(t *testing.T, wd string) string {
	t.Helper()
	for i := 0; i < 30; i++ {
		name := fmt.Sprintf("history-%02d.bak", i)
		p := fixture(t, wd, ".editor-backups/"+name, name)
		future := time.Now().Add(24*time.Hour + time.Duration(i)*time.Minute)
		if err := os.Chtimes(p, future, future); err != nil {
			t.Fatal(err)
		}
	}
	return filepath.Join(wd, ".editor-backups")
}

func TestNewBackupsPinned(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd, explicitBoxRoot: wd}
	dir := seedFutureBackups(t, wd)
	const original = "\xef\xbb\xbf{\r\n}\r\n"
	fixture(t, wd, "config.json", original)
	result := scopedResult(t, a, "/api/fs/write", fields{"rel": "config.json", "content": "{}"}, 200)
	name, ok := result["backupName"].(string)
	if !ok || contents(t, filepath.Join(dir, name)) != original {
		t.Fatal("new backup not retained byte-for-byte")
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 30 {
		t.Fatal("wrong backup count")
	}
	if _, err := os.Stat(filepath.Join(dir, "history-00.bak")); !os.IsNotExist(err) {
		t.Fatal("oldest unpinned backup still present")
	}

	fixture(t, wd, "scripts/tproxy.conf", "PROXY_MODE=1\n")
	fixture(t, wd, "scripts/box.config", "PROXY_IPV6=0\n")
	scopedResult(t, a, "/api/box4/update", fields{"PROXY_MODE": 2, "PROXY_IPV6": 1}, 200)
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 30 {
		t.Fatal("wrong rotation count for multi-file transaction")
	}
	got := map[string]bool{}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "box4_") {
			got[contents(t, filepath.Join(dir, e.Name()))] = true
		}
	}
	if !got["PROXY_MODE=1\n"] || !got["PROXY_IPV6=0\n"] {
		t.Fatal("missing Box4 transaction backups")
	}
}

func TestBox4FailedSwitchPreservesHistory(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd, explicitBoxRoot: wd}
	first := fixture(t, wd, "scripts/tproxy.conf", "PROXY_MODE=1\n")
	second := fixture(t, wd, "scripts/box.config", "PROXY_IPV6=0\n")
	const api = "/api/box4/update"
	body := fields{"PROXY_MODE": 3, "PROXY_IPV6": 1}
	scopedResult(t, a, api, fields{"PROXY_MODE": "invalid_mode_value"}, 400)
	scopedResult(t, a, api, body, 500)
	if _, err := os.Stat(filepath.Join(wd, ".editor-backups")); !os.IsNotExist(err) {
		t.Fatal("preflight created a backup directory")
	}
	dir := seedFutureBackups(t, wd)
	main := fixture(t, wd, ".editor-backups/history-00.bak", "main config backup")
	fixture(t, wd, "scripts/box.tproxy", "echo checked > cleanup-attempted\nexit 2\n")
	for i := 0; i < 3; i++ {
		scopedResult(t, a, api, body, 500)
		entries, err := os.ReadDir(dir)
		if err != nil || len(entries) != 30 || contents(t, main) != "main config backup" {
			t.Fatal("failed switch changed backup history")
		}
		for _, e := range entries {
			if !strings.HasPrefix(e.Name(), "history-") {
				t.Fatal("redundant transaction backup left behind")
			}
		}
	}
	if strings.TrimSpace(contents(t, filepath.Join(wd, "scripts", "cleanup-attempted"))) != "checked" ||
		contents(t, first) != "PROXY_MODE=1\n" || contents(t, second) != "PROXY_IPV6=0\n" {
		t.Fatal("cleanup not exercised or source changed")
	}
}
