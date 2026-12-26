package main

import (
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func scopedResult(t *testing.T, a *appState, path string, body any, status int, header ...string) fields {
	t.Helper()
	v := expect(t, request(a, path, body, header...), status)
	if v["workDir"] != a.getWorkDir() {
		t.Fatalf("%s HTTP %d lost workspace origin", path, status)
	}
	return v
}

func TestWorkspaceResponseOrigins(t *testing.T) {
	wd, root, other := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("PATH", wd)
	a := &appState{workDir: wd, explicitBoxRoot: root}
	const read = "/api/backups/read?name=one.bak"
	const extra = "/api/box4/extra"
	const save = "/api/profiles/save"
	for _, api := range []string{"/api/backups", extra, "/api/profiles"} {
		scopedResult(t, a, api, nil, 200)
	}
	scopedResult(t, a, read, nil, 404)
	file := fixture(t, wd, ".editor-backups/one.bak", "before")
	if scopedResult(t, a, read, nil, 200)["content"] != "before" {
		t.Fatal("backup bytes changed")
	}
	scopedResult(t, a, "/api/backups", nil, 200)
	if err := os.Truncate(file, maxJSONBodyBytes+1); err != nil {
		t.Fatal(err)
	}
	scopedResult(t, a, read, nil, 413)
	fixture(t, root, "scripts/tproxy.conf", "PROXY_MODE=1\n")
	scopedResult(t, a, extra, nil, 200)
	fixture(t, root, "scripts/tproxy.conf", "PROXY_MODE='unfinished\n")
	scopedResult(t, a, extra, nil, 400)
	scopedResult(t, a, save, fields{"name": "demo", "content": "{}"}, 200)
	scopedResult(t, a, "/api/profiles", nil, 200)
	scopedResult(t, a, "/api/profiles/activate", fields{"name": "demo"}, 409)
	scopedResult(t, a, "/api/profiles/activate", fields{"name": "demo", "forceSkipCheck": true}, 200)
	scopedResult(t, a, "/api/profiles/rename", fields{"from": "demo", "to": "next"}, 200)
	scopedResult(t, a, "/api/profiles/delete", fields{"name": "next"}, 200)
	scopedResult(t, a, "/api/profiles/delete", fields{"name": "next"}, 404)
	for _, v := range []fields{
		scopedResult(t, a, read, nil, 409, other),
		scopedResult(t, a, save, fields{}, 409, other),
		scopedResult(t, a, save, fields{"expectedWorkDir": other}, 409, wd),
	} {
		if v["code"] != "WORKSPACE_MISMATCH" || v["error"] != "workDir mismatch" {
			t.Fatal("missing structured workspace conflict")
		}
	}
}

func TestWriteErrorOrigins(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd}
	const api = "/api/fs/write"
	scopedResult(t, a, api, fields{"rel": "config.json"}, 400)
	scopedResult(t, a, api, fields{"rel": "config.json", "content": strings.Repeat("a", maxJSONBodyBytes)}, 413)
	fixture(t, wd, "sing-box.exe", "invalid binary")
	fixture(t, wd, "sing-box", "invalid binary")
	scopedResult(t, a, api, fields{"rel": "config.json", "content": "{}", "checkBeforeWrite": true}, 422)
	fixture(t, wd, "config.json", "{}")
	fixture(t, wd, ".editor-backups", "blocked")
	scopedResult(t, a, api, fields{"rel": "config.json", "content": "{}"}, 500)
	scopedResult(t, a, "/api/backups", nil, 500)
}

func TestProfileCreateOnlyAtomic(t *testing.T) {
	wd := t.TempDir()
	const api = "/api/profiles/save"
	type result struct {
		w       *httptest.ResponseRecorder
		content string
	}
	start, done := make(chan struct{}), make(chan result, 8)
	// Independent locks model two editor instances sharing a directory.
	for i := 0; i < cap(done); i++ {
		go func(i int) {
			<-start
			body := fmt.Sprintf(`{"writer":%d}`, i)
			w := request(&appState{workDir: wd}, api, fields{"name": "demo.json", "content": body, "createOnly": true})
			done <- result{w, body}
		}(i)
	}
	close(start)
	winner := ""
	for i := 0; i < cap(done); i++ {
		r := <-done
		if r.w.Code == 200 && winner == "" {
			winner = r.content
		} else if v := expect(t, r.w, 409); v["code"] != "PROFILE_EXISTS" || v["workDir"] != wd {
			t.Error("wrong create-only conflict")
		}
	}
	path := filepath.Join(wd, ".editor-profiles", "demo.json")
	if winner == "" || contents(t, path) != winner {
		t.Fatal("winning profile overwritten")
	}
	if _, err := os.Stat(filepath.Join(wd, ".editor-backups")); !os.IsNotExist(err) {
		t.Fatal("conflicts created backups")
	}
	scopedResult(t, &appState{workDir: wd}, api, fields{"name": "demo", "content": "{}"}, 200)
	if contents(t, path) != "{}" {
		t.Fatal("ordinary save no longer replaces an existing profile")
	}
}

func TestPublishDoesNotReplaceConcurrentCreator(t *testing.T) {
	dir := t.TempDir()
	tmp := fixture(t, dir, "pending.tmp", "new")
	target := fixture(t, dir, "published.json", "first")
	if err := publishNewFile(tmp, target); !os.IsExist(err) || contents(t, target) != "first" {
		t.Fatal("exclusive publish did not preserve the first file")
	}
}

func TestStrictUnicodeHTTP(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd}
	file := fixture(t, wd, "note.txt", "unchanged")
	post := func(value string, status int) {
		t.Helper()
		raw := `{"rel":"note.txt","content":"` + value + `"}`
		w := httptest.NewRecorder()
		a.handleAPI(w, httptest.NewRequest("POST", "http://127.0.0.1/api/fs/write", strings.NewReader(raw)))
		if expect(t, w, status)["workDir"] != wd {
			t.Fatal("missing write origin")
		}
	}
	for _, invalid := range []string{"\xff", "\xed\xa0\x80", `\uD800`, `\udfff`, `\uD800\u0041`, `\ud800\\uDC00`, `\uDBFF\ud800`} {
		post(invalid, 400)
		if contents(t, file) != "unchanged" {
			t.Fatal("invalid text reached disk")
		}
	}
	post("\xef\xbf\xbd"+`\uFFFD\uD83D\uDE00\\uD800`, 200)
	if contents(t, file) != "\uFFFD\uFFFD\U0001f600\\uD800" {
		t.Fatal("valid U+FFFD, pair or literal escape changed")
	}
	scopedResult(t, a, "/api/profiles/save", fields{"name": "demo", "content": `{"text":"\ud800"}`}, 400)
	scopedResult(t, a, "/api/fs/write", fields{"rel": "config.json", "content": `{"text":"\udfff"}`}, 400)
	scopedResult(t, a, "/api/fs/write", fields{"rel": "config.json", "content": `{"text":"\udfff"} /* unfinished`}, 400)
	const draft = `/* \udfff */ {"text":"\\uD800","pair":"\ud83d\ude00"}`
	scopedResult(t, a, "/api/fs/write", fields{"rel": "config.json", "content": draft}, 200)
	if contents(t, filepath.Join(wd, "config.json")) != draft {
		t.Fatal("valid JSONC escapes changed")
	}
	for rel, api := range map[string]string{
		"note.txt":                 "/api/fs/read?rel=note.txt",
		".editor-backups/note.bak": "/api/backups/read?name=note.bak",
	} {
		fixture(t, wd, rel, "\xff")
		if v := scopedResult(t, a, api, nil, 422); v["content"] != nil {
			t.Fatal("invalid bytes returned to client")
		}
		fixture(t, wd, rel, "\uFFFD")
		if scopedResult(t, a, api, nil, 200)["content"] != "\uFFFD" {
			t.Fatal("valid replacement character rejected")
		}
	}
}

func TestStatic404SecurityHeaders(t *testing.T) {
	a := &appState{webFS: fstest.MapFS{"index.html": {Data: []byte("shell")}}}
	for _, path := range []string{"/assets/missing", "/missing.js?v=1"} {
		w := httptest.NewRecorder()
		a.serveStatic(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 404 {
			t.Fatal("missing resource did not return 404")
		}
		for name, want := range map[string]string{"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store"} {
			if w.Result().Header.Get(name) != want {
				t.Errorf("%s missing %s", path, name)
			}
		}
	}
}
