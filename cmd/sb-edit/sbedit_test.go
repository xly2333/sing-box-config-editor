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
	if _, err := resolveSafeFilePath(dir, "."); err == nil {
		t.Fatal("expected workdir-self error on resolveSafeFilePath('.')")
	}
}

func TestAtomicWritePreservingMetaStripsBOMAndCRLF(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "sub", "config.json")
	if err := atomicWritePreservingMeta(target, []byte("\xef\xbb\xbf{\r\n  \"ok\": true\r\n}\r\n")); err != nil {
		t.Fatalf("first write failed: %v", err)
	}
	got, err := os.ReadFile(target)
	if err != nil || bytes.Contains(got, []byte("\r")) || bytes.HasPrefix(got, []byte{0xEF, 0xBB, 0xBF}) {
		t.Fatalf("expected BOM-free pure LF output, got %q err=%v", string(got), err)
	}
	if err := atomicWritePreservingMeta(target, []byte(`{"ok":2}`)); err != nil {
		t.Fatalf("overwrite failed: %v", err)
	}
	got2, _ := os.ReadFile(target)
	if string(got2) != `{"ok":2}` {
		t.Fatalf("unexpected content %q", string(got2))
	}
}

func TestPruneBackupsWithSubdirsDoesNotPanic(t *testing.T) {
	dir := t.TempDir()
	for i := 0; i < 4; i++ {
		_ = os.Mkdir(filepath.Join(dir, "sub"+string(rune('a'+i))), 0755)
	}
	_ = os.WriteFile(filepath.Join(dir, "a.bak"), []byte("1"), 0644)
	pruneBackups(dir, 3) // 5 entries > 3, only 1 regular file -> must not panic
}

func TestDetectLocalInboundProxy(t *testing.T) {
	dir := t.TempDir()
	// listen_port BEFORE type + JSONC comment
	_ = os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{
		// comment
		"inbounds":[{"type":"tun","tag":"tun-in"},{"listen_port":7080,"listen":"127.0.0.1","type":"mixed","tag":"mixed-in"}]
	}`), 0644)
	if got := detectLocalInboundProxy(dir); got != "http://127.0.0.1:7080" {
		t.Fatalf("expected http://127.0.0.1:7080, got %q", got)
	}
}

func TestConvertSubBodyMultiFormatsAndXray(t *testing.T) {
	clash := "\uFEFF" + `
proxies:
  - { name: "HK-HY2", type: hysteria2, server: hk.example.com, port: 443, password: secret, mport: "20000-30000", obfs: salamander, obfs-password: pw }
  - { name: "Inline-RL", type: vless, server: rl.example.com, port: 443, uuid: 11111111-2222-3333-4444-555555555555, reality-opts: { public-key: inlinePK, short-id: 01ab } }
  - name: "HK-HY2"
    type: vless
    server: jp.example.com
    port: 443 # tls comment
    uuid: 11111111-2222-3333-4444-555555555555
    network: grpc
    alpn:
      - h2
      - http/1.1
    client-fingerprint: chrome
    reality-opts:
      public-key: pub123
      short-id: ab12
    grpc-opts:
      grpc-service-name: gunSvc
`
	fm, obs := convertSubBody(clash)
	if fm != "clash-yaml" || len(obs) != 3 {
		t.Fatalf("expected clash-yaml with 3 nodes, got fm=%s len=%d", fm, len(obs))
	}
	if obs[0]["tag"] != "HK-HY2" || obs[2]["tag"] != "HK-HY2 #2" {
		t.Fatalf("dedup tags mismatch: %v vs %v", obs[0]["tag"], obs[2]["tag"])
	}
	inlineTls, _ := obs[1]["tls"].(map[string]any)
	inlineRl, _ := inlineTls["reality"].(map[string]any)
	if inlineRl["public_key"] != "inlinePK" {
		t.Fatalf("inline nested reality-opts lost: %v", obs[1])
	}
	tr, _ := obs[2]["transport"].(map[string]any)
	tls, _ := obs[2]["tls"].(map[string]any)
	rl, _ := tls["reality"].(map[string]any)
	if tr["type"] != "grpc" || tr["service_name"] != "gunSvc" || rl["public_key"] != "pub123" {
		t.Fatalf("clash transport/reality parse failed after alpn block list: tr=%v tls=%v", tr, tls)
	}

	fmCy, obsCy := convertSubBody(base64.StdEncoding.EncodeToString([]byte(clash)))
	if fmCy != "base64-clash-yaml" || len(obsCy) != 3 {
		t.Fatalf("expected base64-clash-yaml with 3 nodes, got %s %d", fmCy, len(obsCy))
	}

	xrayJSON := `{"outbounds":[{"tag":"xr-vless","protocol":"vless","settings":{"vnext":[{"address":"xr.example.com","port":443,"users":[{"id":"00000000-0000-0000-0000-000000000099","flow":"xtls-rprx-vision"}]}]},"streamSettings":{"network":"ws","wsSettings":{"path":"/ws","headers":{"Host":"cdn.example.com"}},"security":"reality","realitySettings":{"serverName":"www.apple.com","publicKey":"pk1","shortId":"01"}}},{"tag":"direct","protocol":"freedom"}]}`
	fmXr, obsXr := convertSubBody(xrayJSON)
	if fmXr != "xray-json" || len(obsXr) != 1 || obsXr[0]["tag"] != "xr-vless" {
		t.Fatalf("xray-json parse failed: fm=%s obs=%v", fmXr, obsXr)
	}
	if xtr, _ := obsXr[0]["transport"].(map[string]any); xtr["type"] != "ws" || xtr["path"] != "/ws" {
		t.Fatalf("xray ws transport lost: %v", obsXr[0])
	}

	links := strings.Join([]string{
		"hysteria2://user:pw@hy.example.com:443/?sni=hy.example.com&mport=30000-40000#HY 50%+",
		"trojan://tpw@tr.example.com:443/?type=grpc&serviceName=trGrpc#TR",
		"anytls://apw@at.example.com:443/?fp=chrome#AT",
	}, "\n")
	b64 := base64.StdEncoding.EncodeToString([]byte(links))
	fm2, obs2 := convertSubBody(b64)
	if fm2 != "base64-links" || len(obs2) != 3 || obs2[0]["password"] != "user:pw" {
		t.Fatalf("expected base64-links with 3 nodes and full user:pw, got fm=%s len=%d pw=%v", fm2, len(obs2), obs2[0]["password"])
	}
}

func TestConfigsDiscoveryBox4CoreModeAndSecurityGuards(t *testing.T) {
	wd := t.TempDir()
	boxRoot := t.TempDir()
	scriptsDir := filepath.Join(boxRoot, "scripts")
	_ = os.MkdirAll(scriptsDir, 0755)
	_ = os.WriteFile(filepath.Join(wd, "config.json"), []byte(`{"log":{"level":"info"}}`), 0644)
	_ = os.WriteFile(filepath.Join(wd, "config.json23"), []byte(`{"log":{"level":"warn"}}`), 0644)
	_ = os.WriteFile(filepath.Join(wd, "config.json.bak-20261219"), []byte(`{}`), 0644)
	_ = os.WriteFile(filepath.Join(wd, "config.json.bak"), []byte(`{}`), 0644)

	fixture(t, scriptsDir, "box.tproxy", "exit 0\n")
	tpCfg := filepath.Join(scriptsDir, "tproxy.conf")
	_ = os.WriteFile(tpCfg, []byte("# comment 100.0.0.0/8\nPROXY_MODE=0\nPROXY_IPV6=1\nBYPASS_IPv4_LIST=\"0.0.0.0/8 100.0.0.0/8\"\n"), 0644)

	app := &appState{workDir: wd, explicitBoxRoot: boxRoot, listenHost: "127.0.0.1"}

	// DNS rebinding Host attack must be rejected with 403
	rebindReq := httptest.NewRequest(http.MethodGet, "http://evil.example.com/api/env", nil)
	wr := httptest.NewRecorder()
	app.handleAPI(wr, rebindReq)
	if wr.Code != 403 {
		t.Fatalf("expected 403 for DNS rebinding Host, got %d", wr.Code)
	}

	// Cross-origin POST must be rejected with 403
	evilReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:9099/api/profiles/save", bytes.NewBufferString(`{"name":"x","content":"{}"}`))
	evilReq.Header.Set("Origin", "https://evil.example.com")
	we := httptest.NewRecorder()
	app.handleAPI(we, evilReq)
	if we.Code != 403 {
		t.Fatalf("expected 403 for cross-origin POST, got %d", we.Code)
	}

	// Shell injection in BYPASS_APPS_LIST must be rejected with 400
	injReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:9099/api/box4/update", bytes.NewBufferString(`{"BYPASS_APPS_LIST":"com.a $(id)"}`))
	wInj := httptest.NewRecorder()
	app.handleAPI(wInj, injReq)
	if wInj.Code != 400 {
		t.Fatalf("expected 400 for shell injection payload, got %d", wInj.Code)
	}

	cfReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:9099/api/fs/configs", nil)
	wCf := httptest.NewRecorder()
	app.handleAPI(wCf, cfReq)
	var cfRes struct {
		Files []string `json:"files"`
	}
	_ = json.Unmarshal(wCf.Body.Bytes(), &cfRes)
	if len(cfRes.Files) != 2 || cfRes.Files[0] != "config.json" || cfRes.Files[1] != "config.json23" {
		t.Fatalf("unexpected discovered config files: %v", cfRes.Files)
	}

	updReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:9099/api/box4/update", bytes.NewBufferString(`{"PROXY_MODE":3,"BLOCK_QUIC":true}`))
	wUpd := httptest.NewRecorder()
	app.handleAPI(wUpd, updReq)
	if wUpd.Code != 200 {
		t.Fatalf("box4 update failed: %d %s", wUpd.Code, wUpd.Body.String())
	}

	envReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:9099/api/env", nil)
	wEnv := httptest.NewRecorder()
	app.handleAPI(wEnv, envReq)
	var envMap map[string]any
	_ = json.Unmarshal(wEnv.Body.Bytes(), &envMap)
	b4Map, _ := envMap["box4"].(map[string]any)
	if b4Map["proxyMethod"] != "CORE" || b4Map["rawProxyModeNum"] != float64(3) {
		t.Fatalf("expected CORE mode after PROXY_MODE=3 update, got %v", b4Map)
	}

	fixReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:9099/api/box4/fix-cgnat", nil)
	w3 := httptest.NewRecorder()
	app.handleAPI(w3, fixReq)
	if w3.Code != 200 {
		t.Fatalf("fix-cgnat failed: %d %s", w3.Code, w3.Body.String())
	}
	fixedBytes, _ := os.ReadFile(tpCfg)
	if !strings.Contains(string(fixedBytes), `BYPASS_IPv4_LIST="0.0.0.0/8 100.0.0.0/10 100.128.0.0/9"`) {
		t.Fatalf("tproxy.conf not split properly (or only comment edited): %s", string(fixedBytes))
	}
}
