package main

import (
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestRejectNonLocalPaths(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd}
	file := fixture(t, wd, "outside_dir_probe", "before")
	for _, rel := range []string{
		"/outside_dir_probe", `\outside_dir_probe`, `\\host.invalid\share\outside_dir_probe`,
		"//host.invalid/share/outside_dir_probe", `D:outside_dir_probe`, `D:\outside_dir_probe`,
		`\\?\D:\outside_dir_probe`, "outside_dir_probe:stream", "../outside_dir_probe", file,
	} {
		q := url.QueryEscape(rel)
		for _, api := range []string{"/api/fs/read?rel=", "/api/fs/list?rel=", "/api/logs?rel=", "/api/backups/read?name="} {
			expect(t, request(a, api+q, nil), 400)
		}
		expect(t, request(a, "/api/fs/write", fields{"rel": rel, "content": "after"}), 400)
		expect(t, request(a, "/api/profiles/save", fields{"name": rel, "content": "{}"}), 400)
		expect(t, request(a, "/api/service", fields{"action": "status", "configFile": rel}), 400)
		expect(t, request(a, "/api/sub/fetch", fields{"url": "http://127.0.0.1:0", "configFile": rel}), 400)
	}
	if contents(t, file) != "before" {
		t.Fatal("absolute path was rewritten as relative")
	}
}

func linkFixture(t *testing.T, target, path string) {
	t.Helper()
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
}

func TestRejectLinkedParentsAndJunctions(t *testing.T) {
	kinds := []string{"symlink"}
	if runtime.GOOS == "windows" {
		kinds = append(kinds, "junction")
	}
	for _, kind := range kinds {
		t.Run(kind, func(t *testing.T) {
			wd, outside := t.TempDir(), t.TempDir()
			a := &appState{workDir: wd}
			file := fixture(t, outside, "nested/outside_dir_probe.log", "outside_dir_probe")
			fixture(t, outside, "outside_dir_probe.log", "outside_dir_probe")
			link := filepath.Join(wd, "log")
			if kind == "junction" {
				_, err := runCmdEnv(10*time.Second, wd, []string{"W1_LINK=" + link, "W1_TARGET=" + outside},
					"powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
					`New-Item -ItemType Junction -Path $env:W1_LINK -Target $env:W1_TARGET -ErrorAction Stop | Out-Null`)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() {
					if err := os.Remove(link); err != nil {
						t.Error(err)
					}
				})
			} else {
				linkFixture(t, outside, link)
			}
			const rel = "log/nested/outside_dir_probe.log"
			expect(t, request(a, "/api/fs/list?rel=log/..", nil), 400)
			expect(t, request(a, "/api/fs/write", fields{"rel": "log/../probe.txt", "content": "unexpected"}), 400)
			expect(t, request(a, "/api/fs/read?rel="+rel, nil), 400)
			expect(t, request(a, "/api/fs/list?rel=log/nested", nil), 400)
			expect(t, request(a, "/api/fs/write", fields{"rel": rel, "content": "after"}), 400)
			expect(t, request(a, "/api/fs/write", fields{"rel": "log/new/created", "content": "new"}), 400)
			expect(t, request(a, "/api/logs?rel="+rel, nil), 400)
			expect(t, request(a, "/api/env/workdir", fields{"workDir": filepath.Join(link, "nested")}), 400)
			expect(t, request(&appState{workDir: link}, "/api/fs/read?rel=outside_dir_probe.log", nil), 400)
			if len(expect(t, request(a, "/api/fs/list", nil), 200)["entries"].([]any)) != 0 {
				t.Fatal("linked directory in listing")
			}
			view := expect(t, request(a, "/api/logs", nil), 200)
			if view["file"] != nil || view["content"] != "" || len(view["available"].([]any)) != 0 {
				t.Fatal("auto-discovery followed linked directory")
			}
			if contents(t, file) != "outside_dir_probe" {
				t.Fatal("external file changed")
			}
			if _, err := os.Stat(filepath.Join(outside, "new")); !os.IsNotExist(err) {
				t.Fatal("external directory created")
			}
		})
	}
}

func TestRejectLinkedFilesAndStores(t *testing.T) {
	wd, outside := t.TempDir(), t.TempDir()
	a := &appState{workDir: wd, explicitBoxRoot: outside}
	file := fixture(t, outside, "outside_dir_probe.json", "{}")
	fixture(t, outside, "run/run.log", "outside_dir_probe")
	fixture(t, wd, "log/local.log", "inside")
	for _, rel := range []string{"config.json", "sing-box.log", "log/probe.log", ".editor-backups/probe.bak", ".editor-profiles/probe.json"} {
		path := filepath.Join(wd, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		linkFixture(t, file, path)
	}
	for _, api := range []string{"/api/fs/read?rel=config.json", "/api/backups/read?name=probe.bak", "/api/logs?rel=sing-box.log", "/api/logs?rel=log/probe.log"} {
		expect(t, request(a, api, nil), 400)
	}
	for _, api := range []string{"activate", "save", "delete", "rename"} {
		scopedResult(t, a, "/api/profiles/"+api, fields{"name": "probe", "content": "{}", "from": "probe", "to": "new"}, 400)
	}
	expect(t, request(a, "/api/fs/write", fields{"rel": "config.json", "content": "after"}), 400)
	for api, field := range map[string]string{"/api/profiles": "profiles", "/api/backups": "backups", "/api/fs/configs": "files"} {
		v := expect(t, request(a, api, nil), 200)[field]
		if v != nil && len(v.([]any)) != 0 {
			t.Fatalf("%s listed a link", api)
		}
	}
	v := expect(t, request(a, "/api/logs", nil), 200)
	if v["content"] != "inside" || len(v["available"].([]any)) != 1 {
		t.Fatal("unsafe log discovered")
	}
	if contents(t, file) != "{}" {
		t.Fatal("external file changed")
	}

	wd = t.TempDir()
	a = &appState{workDir: wd, explicitBoxRoot: wd}
	for _, sub := range []string{".editor-profiles", ".editor-backups", "scripts", "configs"} {
		linkFixture(t, outside, filepath.Join(wd, sub))
	}
	original := fixture(t, wd, "config.json", "{}")
	for _, api := range []string{"/api/backups", "/api/profiles", "/api/box4/extra", "/api/backups/read?name=probe.bak"} {
		scopedResult(t, a, api, nil, 400)
	}
	scopedResult(t, a, "/api/profiles/save", fields{"name": "demo", "content": "{}"}, 400)
	scopedResult(t, a, "/api/fs/write", fields{"rel": "config.json", "content": "after"}, 400)
	list := expect(t, request(a, "/api/fs/configs", nil), 200)["files"].([]any)
	if len(list) != 1 || list[0] != "config.json" || contents(t, original) != "{}" {
		t.Fatal("linked store bypassed guard")
	}
	entries, err := os.ReadDir(outside)
	if err != nil || len(entries) != 2 {
		t.Fatal("external store modified")
	}
}

func TestSubscriptionRechecksParentLinks(t *testing.T) {
	wd, outside := t.TempDir(), t.TempDir()
	a := &appState{workDir: wd}
	path := filepath.Join(wd, "source", "probe.json")
	res, err := a.reserveCache(wd, path)
	if err != nil {
		t.Fatal(err)
	}
	linkFixture(t, outside, filepath.Join(wd, "source"))
	if err := a.finishCache(wd, path, res, []byte("{}")); err == nil {
		t.Fatal("late link accepted")
	}
	if files, err := os.ReadDir(outside); err != nil || len(files) != 0 {
		t.Fatal("wrote outside workspace")
	}
	if err := atomicWritePreservingMeta(path, []byte("new")); err == nil {
		t.Fatal("storage bypassed link guard")
	}
}

func TestListedNamesStayDistinct(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd}
	for _, prefix := range []string{"", ".editor-profiles/"} {
		fixture(t, wd, prefix+"demo.json", `{"id":1}`)
		fixture(t, wd, prefix+" demo.json", `{"id":2}`)
	}
	if v := scopedResult(t, a, "/api/fs/read?rel=%20demo.json", nil, 200); v["content"] != `{"id":2}` {
		t.Fatal("read a different file with a trimmed name")
	}
	scopedResult(t, a, "/api/fs/write", fields{"rel": " demo.json", "content": "{}"}, 200)
	if contents(t, filepath.Join(wd, "demo.json")) != `{"id":1}` {
		t.Fatal("overwrote a different file")
	}
	t.Setenv("PATH", wd)
	scopedResult(t, a, "/api/profiles/save", fields{"name": " demo", "content": `{"id":3}`}, 200)
	scopedResult(t, a, "/api/profiles/activate", fields{"name": " demo", "targetConfig": " demo.json", "forceSkipCheck": true}, 200)
	if contents(t, filepath.Join(wd, " demo.json")) != `{"id":3}` || contents(t, filepath.Join(wd, "demo.json")) != `{"id":1}` {
		t.Fatal("activation changed the wrong configuration")
	}
	scopedResult(t, a, "/api/profiles/delete", fields{"name": " demo"}, 200)
	dir := filepath.Join(wd, ".editor-profiles")
	if _, err := os.Stat(filepath.Join(dir, " demo.json")); !os.IsNotExist(err) || contents(t, filepath.Join(dir, "demo.json")) != `{"id":1}` {
		t.Fatal("deleted a different profile")
	}
	folder := filepath.Join(dir, "folder.json")
	if err := os.Mkdir(folder, 0700); err != nil {
		t.Fatal(err)
	}
	scopedResult(t, a, "/api/profiles/rename", fields{"from": "folder", "to": "moved"}, 400)
	scopedResult(t, a, "/api/profiles/delete", fields{"name": "folder"}, 400)
	if info, err := os.Stat(folder); err != nil || !info.IsDir() {
		t.Fatal("directory modified as a profile")
	}
}
