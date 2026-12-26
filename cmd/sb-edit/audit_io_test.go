package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func fixture(t *testing.T, root, rel, data string) string {
	t.Helper()
	p := filepath.Join(root, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	return p
}

func contents(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func request(a *appState, path string, body any, header ...string) *httptest.ResponseRecorder {
	method := "GET"
	var b []byte
	if body != nil {
		method = "POST"
		b, _ = json.Marshal(body)
	}
	r := httptest.NewRequest(method, "http://127.0.0.1"+path, bytes.NewReader(b))
	if len(header) > 0 {
		r.Header.Set("X-SB-WorkDir", header[0])
	}
	w := httptest.NewRecorder()
	a.handleAPI(w, r)
	return w
}

type fields = map[string]any

func expect(t *testing.T, w *httptest.ResponseRecorder, status int) fields {
	t.Helper()
	var v fields
	if w.Code != status || json.Unmarshal(w.Body.Bytes(), &v) != nil {
		t.Fatalf("HTTP %d, expected %d", w.Code, status)
	}
	if status >= 400 && v["ok"] != false {
		t.Fatal("failure reported success")
	}
	if status == 422 && v["rel"] == nil {
		t.Fatal("missing rel")
	}
	return v
}

func TestReadWorkspaceSnapshot(t *testing.T) {
	first, second := t.TempDir(), t.TempDir()
	fixture(t, first, "config.json", "{\"a\":true}")
	fixture(t, second, "config.json", "{}")
	fixture(t, second, "source/local.json", "[]")
	a := &appState{workDir: first}
	old := request(a, "/api/fs/read?rel=config.json", nil)
	expect(t, request(a, "/api/env/workdir", fields{"workDir": second}, first), 200)
	env := expect(t, request(a, "/api/env?probe=identity", nil), 200)
	got := expect(t, old, 200)
	if got["workDir"] != first || got["content"] != "{\"a\":true}" || env["workDir"] != second {
		t.Fatal("late config lost its original workspace")
	}
	for _, rel := range []string{"config.json", "source/local.json", "source/missing.json"} {
		status := 200
		if rel == "source/missing.json" {
			status = 404
		}
		if expect(t, request(a, "/api/fs/read?rel="+rel, nil), status)["workDir"] != second {
			t.Fatal("wrong read workspace for", rel)
		}
	}
}

func TestWorkspaceScopeAndBody(t *testing.T) {
	wd, other := t.TempDir(), t.TempDir()
	a := &appState{workDir: wd}
	path := fixture(t, wd, "config.json", "{}")
	for _, v := range []any{nil, true, 12, []int{1}, " "} {
		expect(t, request(a, "/api/fs/write", fields{"rel": "config.json", "content": v}), 400)
	}
	expect(t, request(a, "/api/fs/write", fields{"rel": "config.json"}), 400)
	for _, api := range []string{"/api/fs/write", "/api/profiles/save", "/api/profiles/activate", "/api/service", "/api/box4/update", "/api/sub/fetch", "/api/env/workdir"} {
		for _, w := range []*httptest.ResponseRecorder{
			request(a, api, fields{"expectedWorkDir": other}, wd),
			request(a, api, fields{}, other),
		} {
			if m := expect(t, w, 409); m["error"] != "workDir mismatch" || m["ok"] != false {
				t.Fatal("scope conflict contract")
			}
		}
	}
	if contents(t, path) != "{}" {
		t.Fatal("bad input overwrote config")
	}
	expect(t, request(a, "/api/fs/write", fields{"rel": "config.json", "expectedWorkDir": wd + "/sub/..", "content": "{\"v\":1}"}, wd+"/."), 200)
	expect(t, request(a, "/api/fs/list?rel=config.json", nil), 400)
	expect(t, request(a, "/api/fs/list?rel=missing", nil), 404)
	expect(t, request(a, "/api/profiles/bad", fields{}), 404)
	expect(t, request(a, "/api/profiles/save", nil), 405)
	expect(t, request(a, "/api/profiles/delete", fields{}), 400)
	expect(t, request(a, "/api/fs/write", fields{"content": strings.Repeat("a", maxJSONBodyBytes)}), 413)
	if err := os.Truncate(path, maxJSONBodyBytes+1); err != nil {
		t.Fatal(err)
	}
	if expect(t, request(a, "/api/fs/read?rel=config.json", nil), 413)["workDir"] != a.getWorkDir() {
		t.Fatal("oversized read lost its workspace")
	}
}

func TestStrictBackupsAndConcurrentSaves(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd}
	path := fixture(t, wd, "source/x.json", "v0")
	blocked := fixture(t, wd, ".editor-backups", "blocked")
	const api = "/api/fs/write"
	expect(t, request(a, api, fields{"rel": "source/x.json", "backup": false, "content": "lost"}), 500)
	if contents(t, path) != "v0" {
		t.Fatal("overwrote without backup")
	}
	if err := os.Remove(blocked); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := 1; i <= 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			w := request(a, api, fields{"rel": "source/x.json", "content": fmt.Sprintf("v%d", i)})
			if w.Code != 200 {
				t.Errorf("save %d failed", i)
			}
		}(i)
	}
	wg.Wait()
	entries, err := os.ReadDir(blocked)
	if err != nil || len(entries) != 20 {
		t.Fatalf("expected 20 backups, got %d", len(entries))
	}
	got := map[string]bool{contents(t, path): true}
	for _, e := range entries {
		got[contents(t, filepath.Join(blocked, e.Name()))] = true
	}
	if len(got) != 21 {
		t.Fatal("lost a revision")
	}
	for _, data := range []string{"a\n\nb\n", "a\n\nb"} {
		file := fixture(t, wd, "x.log", data)
		if readTailLines(file, 1) != "b" || readTailLines(file, 2) != "\nb" {
			t.Fatal("tail lost lines")
		}
	}
}

func TestProfileIdentityAndSkipCheck(t *testing.T) {
	wd := t.TempDir()
	t.Setenv("PATH", wd)
	a := &appState{workDir: wd}
	const save = "/api/profiles/save"
	const activate = "/api/profiles/activate"
	cfg := fixture(t, wd, "config.json", "{}")
	expect(t, request(a, save, fields{"name": "lab"}), 400)
	for _, bad := range []string{"", "null", "[]", "{,}", "{\"x\":[,]}", "{}/*", "{\"x\":1/*bad*/2}", "{broken}"} {
		expect(t, request(a, save, fields{"name": "lab", "content": bad}), 400)
	}
	const valid = `/* head */ {"v":"//,}", "list":[1,], // x
 }`
	expect(t, request(a, save, fields{"name": "lab", "content": "{}"}), 200)
	res := expect(t, request(a, save, fields{"name": "lab.json.json", "content": valid}), 200)
	if res["name"] != "lab.json" {
		t.Fatal("unstable ID")
	}
	body := fields{"name": res["name"]}
	res = expect(t, request(a, activate, body), 409)
	if res["needsConfirm"] != true || res["skipped"] != true || contents(t, cfg) != "{}" {
		t.Fatal("skip contract")
	}
	body["forceSkipCheck"] = true
	blocked := fixture(t, wd, ".editor-backups", "no")
	expect(t, request(a, activate, body), 500)
	if contents(t, cfg) != "{}" {
		t.Fatal("activation overwrote without backup")
	}
	if err := os.Remove(blocked); err != nil {
		t.Fatal(err)
	}
	expect(t, request(a, activate, body), 200)
	if contents(t, cfg) != valid {
		t.Fatal("activated wrong profile")
	}
	fixture(t, wd, ".editor-profiles/lab.json.json", "[]")
	expect(t, request(a, activate, body), 422)
	expect(t, request(a, "/api/profiles/rename", fields{"from": "lab.json", "to": "new.json.json"}), 200)
	expect(t, request(a, "/api/profiles/delete", fields{"name": "new.json"}), 200)
	if contents(t, filepath.Join(wd, ".editor-profiles/lab.json")) != "{}" {
		t.Fatal("wrong profile deleted")
	}
}

func TestFailedCheckHasRel(t *testing.T) {
	wd := t.TempDir()
	fixture(t, wd, "sing-box.exe", "invalid binary")
	fixture(t, wd, "sing-box", "invalid binary")
	w := request(&appState{workDir: wd}, "/api/fs/write", fields{"rel": "config.json", "content": "{}", "checkBeforeWrite": true})
	if expect(t, w, 422)["rel"] != "config.json" {
		t.Fatal("wrong rel")
	}
}
