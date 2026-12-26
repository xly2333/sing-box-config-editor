package main

import (
	"net/url"
	"path/filepath"
	"strings"
	"testing"
)

func TestF1CreateOnlyMustBeBoolean(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd}
	path := fixture(t, wd, ".editor-profiles/keep.json", "{}")
	for _, value := range []any{nil, "false", "true", 0, 1, []any{}, fields{}, true, false} {
		want := 400
		if value == true {
			want = 409
		} else if value == false {
			want = 200
		}
		v := scopedResult(t, a, "/api/profiles/save", fields{"name": "keep", "content": `{"v":1}`, "createOnly": value}, want)
		if want == 409 && v["code"] != "PROFILE_EXISTS" {
			t.Fatal("lost conflict code")
		}
		if (contents(t, path) == "{}") != (want != 200) {
			t.Fatal("invalid createOnly overwrote a profile or false failed to overwrite")
		}
	}
}

func TestF1GetWorkspaceQuery(t *testing.T) {
	wd := filepath.Join(t.TempDir(), "目录 + 文档")
	fixture(t, wd, "config.json", "{}")
	a := &appState{workDir: wd}
	right, wrong := url.QueryEscape(wd), url.QueryEscape(wd+"其他")
	const endpoint = "/api/profiles?expectedWorkDir="
	scopedResult(t, a, endpoint+right, nil, 200, wd)
	for _, q := range []struct{ query, header string }{
		{wrong, wd}, {right, wd + "2"}, {"", wd}, {right + "&expectedWorkDir=" + wrong, wd},
	} {
		if v := scopedResult(t, a, endpoint+q.query, nil, 409, q.header); v["code"] != "WORKSPACE_MISMATCH" {
			t.Fatal("missing workspace mismatch")
		}
	}
	scopedResult(t, a, endpoint+wrong, nil, 409)
}

func TestF1InnerSurrogates(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd}
	const file = "configs/a.jsonc"
	const bak = "configs_a.jsonc.20261225-010203.000-00000001.bak"
	const valid = `// "\uD800"
	{"a":"\uD800\uDC00", "b":"\\uD800","c":"�\uFFFD", /* "\udfff" */}`
	for _, content := range []string{`{"a":"\ud800"}`, `{"\udfff":1}`, `{"a":"\ud800\\udfff","a":1}`, valid} {
		read, write := 422, 400
		if content == valid {
			read, write = 200, 200
		}
		for _, item := range []struct{ rel, api string }{
			{file, "/api/fs/read?rel=" + file}, {".editor-backups/" + bak, "/api/backups/read?name=" + bak},
		} {
			fixture(t, wd, item.rel, content)
			v := scopedResult(t, a, item.api, nil, read)
			if read == 422 && v["content"] != nil || read == 200 && v["content"] != content {
				t.Fatal("invalid text read result")
			}
		}
		scopedResult(t, a, "/api/fs/write", fields{"rel": file, "content": content}, write)
		scopedResult(t, a, "/api/profiles/save", fields{"name": "test", "content": content}, write)
		check := checkDiskConfigBeforeStart(wd, "", file)
		if content != valid && (check.Skipped || check.OK || !strings.Contains(check.Output, "UTF-16")) {
			t.Fatal("bad escape reached kernel")
		}
		if content == valid && !check.Skipped {
			t.Fatal("valid config did not reach missing-kernel check")
		}
		scopedResult(t, a, "/api/fs/write", fields{"rel": "app.log", "content": content}, 200)
		scopedResult(t, a, "/api/fs/read?rel=app.log", nil, 200)
		fixture(t, wd, ".editor-backups/app.log.bak", content)
		scopedResult(t, a, "/api/backups/read?name=app.log.bak", nil, 200)
	}
}

func TestF1BoxRollbackPreservesBytes(t *testing.T) {
	root := t.TempDir()
	const original = "\ufeffPROXY_MODE=1\r\n# original\r\n"
	path := fixture(t, root, "scripts/tproxy.conf", original)
	fixture(t, root, "scripts/box.config", "BLOCK_QUIC=0\n")
	s, err := readBoxSnapshot(root)
	if err != nil || len(s.files) != 2 {
		t.Fatal("missing snapshots", err)
	}
	s.files[0].next = "PROXY_MODE=2\n"
	s.files[1].next = "BLOCK_QUIC=1\n"
	a := &appState{workDir: root}
	// Simulate a non-file replacing the second destination after preparation.
	s.files[1].path = filepath.Dir(path)
	changed, err := a.replaceBoxFiles(s.files)
	if !changed || err == nil || contents(t, path) != original {
		t.Fatal("partial write did not restore original bytes")
	}
	fixture(t, root, "scripts/tproxy.conf", s.files[0].original)
	if err := s.commit(a, root, root, false); err == nil || !strings.Contains(err.Error(), "已变化") {
		t.Fatal("byte-only change was ignored")
	}
}
