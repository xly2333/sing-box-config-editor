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

func TestDetectLocalInboundProxy(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{"inbounds":[{"type":"tun","tag":"tun-in"},{"type":"mixed","tag":"mixed-in","listen":"127.0.0.1","listen_port":7080}]}`), 0644)
	if got := detectLocalInboundProxy(dir); got != "http://127.0.0.1:7080" {
		t.Fatalf("expected http://127.0.0.1:7080, got %q", got)
	}
}

func TestConvertSubBodyMultiFormatsAndXray(t *testing.T) {
	clash := `
proxies:
  - { name: "HK-HY2", type: hysteria2, server: hk.example.com, port: 443, password: secret, mport: "20000-30000", obfs: salamander, obfs-password: pw }
  - name: "HK-HY2"
    type: vless
    server: jp.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    network: grpc
    client-fingerprint: chrome
    reality-opts:
      public-key: pub123
      short-id: ab12
    grpc-opts:
      grpc-service-name: gunSvc
`
	fm, obs := convertSubBody(clash)
	if fm != "clash-yaml" || len(obs) != 2 {
		t.Fatalf("expected clash-yaml with 2 nodes, got fm=%s len=%d", fm, len(obs))
	}
	if obs[0]["tag"] != "HK-HY2" || obs[1]["tag"] != "HK-HY2 #2" {
		t.Fatalf("dedup tags mismatch: %v vs %v", obs[0]["tag"], obs[1]["tag"])
	}
	ports, _ := obs[0]["server_ports"].([]string)
	if len(ports) != 1 || ports[0] != "20000:30000" {
		t.Fatalf("expected server_ports [20000:30000], got %v", obs[0]["server_ports"])
	}
	tr, _ := obs[1]["transport"].(map[string]any)
	tls, _ := obs[1]["tls"].(map[string]any)
	rl, _ := tls["reality"].(map[string]any)
	if tr["type"] != "grpc" || tr["service_name"] != "gunSvc" || rl["public_key"] != "pub123" {
		t.Fatalf("clash transport/reality parse failed: tr=%v tls=%v", tr, tls)
	}

	fmCy, obsCy := convertSubBody(base64.StdEncoding.EncodeToString([]byte(clash)))
	if fmCy != "base64-clash-yaml" || len(obsCy) != 2 {
		t.Fatalf("expected base64-clash-yaml with 2 nodes, got %s %d", fmCy, len(obsCy))
	}

	xrayJSON := `{"outbounds":[{"tag":"xr-vless","protocol":"vless","settings":{"vnext":[{"address":"xr.example.com","port":443,"users":[{"id":"00000000-0000-0000-0000-000000000099","flow":"xtls-rprx-vision"}]}]},"streamSettings":{"network":"tcp","security":"reality","realitySettings":{"serverName":"www.apple.com","publicKey":"pk1","shortId":"01"}}},{"tag":"direct","protocol":"freedom"}]}`
	fmXr, obsXr := convertSubBody(xrayJSON)
	if fmXr != "xray-json" || len(obsXr) != 1 || obsXr[0]["tag"] != "xr-vless" {
		t.Fatalf("xray-json parse failed: fm=%s obs=%v", fmXr, obsXr)
	}

	links := strings.Join([]string{
		"hysteria2://pw@hy.example.com:443/?sni=hy.example.com&mport=30000-40000#HY",
		"trojan://tpw@tr.example.com:443/?type=grpc&serviceName=trGrpc#TR",
		"anytls://apw@at.example.com:443/?fp=chrome#AT",
	}, "\n")
	b64 := base64.StdEncoding.EncodeToString([]byte(links))
	fm2, obs2 := convertSubBody(b64)
	if fm2 != "base64-links" || len(obs2) != 3 {
		t.Fatalf("expected base64-links with 3 nodes, got fm=%s len=%d", fm2, len(obs2))
	}
}

func TestConfigsDiscoveryBox4CoreModeAndUpdateHandlers(t *testing.T) {
	wd := t.TempDir()
	boxRoot := t.TempDir()
	scriptsDir := filepath.Join(boxRoot, "scripts")
	_ = os.MkdirAll(scriptsDir, 0755)
	_ = os.WriteFile(filepath.Join(wd, "config.json"), []byte(`{"log":{"level":"info"}}`), 0644)
	_ = os.WriteFile(filepath.Join(wd, "config.json23"), []byte(`{"log":{"level":"warn"}}`), 0644)
	_ = os.WriteFile(filepath.Join(wd, "config.json.bak-20261219"), []byte(`{}`), 0644)

	tpCfg := filepath.Join(scriptsDir, "tproxy.conf")
	_ = os.WriteFile(tpCfg, []byte("PROXY_MODE=0\nPROXY_IPV6=1\nBYPASS_IPv4_LIST=\"0.0.0.0/8 100.0.0.0/8\"\n"), 0644)

	app := &appState{workDir: wd, explicitBoxRoot: boxRoot}

	evilReq := httptest.NewRequest(http.MethodPost, "/api/profiles/save", bytes.NewBufferString(`{"name":"x","content":"{}"}`))
	evilReq.Header.Set("Origin", "https://evil.example.com")
	we := httptest.NewRecorder()
	app.handleAPI(we, evilReq)
	if we.Code != 403 {
		t.Fatalf("expected 403 for cross-origin POST, got %d", we.Code)
	}

	cfReq := httptest.NewRequest(http.MethodGet, "/api/fs/configs", nil)
	wCf := httptest.NewRecorder()
	app.handleAPI(wCf, cfReq)
	var cfRes struct{ Files []string `json:"files"` }
	_ = json.Unmarshal(wCf.Body.Bytes(), &cfRes)
	if len(cfRes.Files) != 2 || cfRes.Files[0] != "config.json" || cfRes.Files[1] != "config.json23" {
		t.Fatalf("unexpected discovered config files: %v", cfRes.Files)
	}

	updReq := httptest.NewRequest(http.MethodPost, "/api/box4/update", bytes.NewBufferString(`{"PROXY_MODE":3,"BLOCK_QUIC":true}`))
	wUpd := httptest.NewRecorder()
	app.handleAPI(wUpd, updReq)
	if wUpd.Code != 200 {
		t.Fatalf("box4 update failed: %d %s", wUpd.Code, wUpd.Body.String())
	}

	envReq := httptest.NewRequest(http.MethodGet, "/api/env", nil)
	wEnv := httptest.NewRecorder()
	app.handleAPI(wEnv, envReq)
	var envMap map[string]any
	_ = json.Unmarshal(wEnv.Body.Bytes(), &envMap)
	b4Map, _ := envMap["box4"].(map[string]any)
	if b4Map["proxyMethod"] != "CORE" || b4Map["rawProxyModeNum"] != float64(3) {
		t.Fatalf("expected CORE mode after PROXY_MODE=3 update, got %v", b4Map)
	}

	fixReq := httptest.NewRequest(http.MethodPost, "/api/box4/fix-cgnat", nil)
	w3 := httptest.NewRecorder()
	app.handleAPI(w3, fixReq)
	if w3.Code != 200 {
		t.Fatalf("fix-cgnat failed: %d %s", w3.Code, w3.Body.String())
	}
	fixedBytes, _ := os.ReadFile(tpCfg)
	if !strings.Contains(string(fixedBytes), "100.0.0.0/10 100.128.0.0/9") || strings.Contains(string(fixedBytes), "100.0.0.0/8") {
		t.Fatalf("tproxy.conf not split properly: %s", string(fixedBytes))
	}
}
