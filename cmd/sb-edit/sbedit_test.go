package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestResolveSafePathRejectsTraversal(t *testing.T) {
	dir := t.TempDir()
	p, err := resolveSafePath(dir, "source/R.json")
	if err != nil || !strings.HasSuffix(p, filepath.Join("source", "R.json")) {
		t.Fatalf("expected valid path, got %q err=%v", p, err)
	}
	if _, err := resolveSafePath(dir, "../outside.json"); err == nil {
		t.Fatal("expected path traversal error")
	}
	if _, err := resolveSafePath(dir, "   "); err == nil {
		t.Fatal("expected empty path error")
	}
}

func TestAtomicWritePreservingMeta(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "sub", "config.json")
	if err := atomicWritePreservingMeta(target, []byte(`{"ok":true}`)); err != nil {
		t.Fatalf("first write failed: %v", err)
	}
	if err := atomicWritePreservingMeta(target, []byte(`{"ok":2}`)); err != nil {
		t.Fatalf("overwrite failed: %v", err)
	}
	got, err := os.ReadFile(target)
	if err != nil || string(got) != `{"ok":2}` {
		t.Fatalf("unexpected content %q err=%v", string(got), err)
	}
}

func TestConvertSubBodyMultiFormats(t *testing.T) {
	clash := `
proxies:
  - { name: "HK-HY2", type: hysteria2, server: hk.example.com, port: 443, password: secret, obfs: salamander, obfs-password: pw }
  - name: "HK-HY2"
    type: vless
    server: jp.example.com
    port: 8443
    uuid: 11111111-2222-3333-4444-555555555555
    tls: true
`
	fm, obs := convertSubBody(clash)
	if fm != "clash-yaml" || len(obs) != 2 {
		t.Fatalf("expected clash-yaml with 2 nodes, got fm=%s len=%d", fm, len(obs))
	}
	if obs[0]["tag"] != "HK-HY2" || obs[1]["tag"] != "HK-HY2 #2" {
		t.Fatalf("dedup tags mismatch: %v vs %v", obs[0]["tag"], obs[1]["tag"])
	}

	links := strings.Join([]string{
		"hysteria2://pw@hy.example.com:443/?sni=hy.example.com#HY",
		"trojan://tpw@tr.example.com:443/?sni=tr.example.com#TR",
		"anytls://apw@at.example.com:443/?fp=chrome#AT",
	}, "\n")
	b64 := base64.StdEncoding.EncodeToString([]byte(links))
	fm2, obs2 := convertSubBody(b64)
	if fm2 != "base64-links" || len(obs2) != 3 {
		t.Fatalf("expected base64-links with 3 nodes, got fm=%s len=%d", fm2, len(obs2))
	}
}

func TestProfilesAndBox4CgnatFixHandlers(t *testing.T) {
	wd := t.TempDir()
	boxRoot := t.TempDir()
	scriptsDir := filepath.Join(boxRoot, "scripts")
	_ = os.MkdirAll(scriptsDir, 0755)
	_ = os.WriteFile(filepath.Join(wd, "config.json"), []byte(`{"log":{"level":"info"}}`), 0644)

	// Classic box4magisk box.config with 100.0.0.0/8 CGNAT conflict
	boxCfg := filepath.Join(scriptsDir, "box.config")
	_ = os.WriteFile(boxCfg, []byte("intranet=(0.0.0.0/8 10.0.0.0/8 100.0.0.0/8 127.0.0.0/8)\n"), 0644)

	app := &appState{workDir: wd, explicitBoxRoot: boxRoot}

	// 1. Save & list profile
	saveReq := httptest.NewRequest(http.MethodPost, "/api/profiles/save", bytes.NewBufferString(`{"name":"gaming","content":"{\"log\":{\"level\":\"warn\"}}"}`))
	w1 := httptest.NewRecorder()
	app.handleAPI(w1, saveReq)
	if w1.Code != 200 {
		t.Fatalf("profile save failed: %d %s", w1.Code, w1.Body.String())
	}

	// 2. Detect CGNAT issue in box.config
	chkReq := httptest.NewRequest(http.MethodGet, "/api/box4/extra", nil)
	w2 := httptest.NewRecorder()
	app.handleAPI(w2, chkReq)
	var extra map[string]any
	_ = json.Unmarshal(w2.Body.Bytes(), &extra)
	if extra["available"] != true || extra["hasTailscaleCgnatIssue"] != true {
		t.Fatalf("expected CGNAT issue detected in box.config, got %v", extra)
	}

	// 3. Fix CGNAT issue
	fixReq := httptest.NewRequest(http.MethodPost, "/api/box4/fix-cgnat", nil)
	w3 := httptest.NewRecorder()
	app.handleAPI(w3, fixReq)
	if w3.Code != 200 {
		t.Fatalf("fix-cgnat failed: %d %s", w3.Code, w3.Body.String())
	}
	fixedBytes, _ := os.ReadFile(boxCfg)
	if !strings.Contains(string(fixedBytes), "100.0.0.0/10 100.128.0.0/9") || strings.Contains(string(fixedBytes), "100.0.0.0/8") {
		t.Fatalf("box.config not split properly: %s", string(fixedBytes))
	}
}
