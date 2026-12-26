package main

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestSubscriptionConversionContracts(t *testing.T) {
	const yaml = `proxies:
  - "name": 'a''b'
    'type': vless
    server: example.invalid
    port: 443
    tls: true
    alpn:
    - h2
    - http/1.1
    network: ws
    ws-opts:
      headers:
        Host: cdn.invalid
      path: /chat?ed=1
      max-early-data: 1024
  - {"name": "two", 'type': vmess, server: b.invalid, port: '443', network: h2, h2-opts: {host: ["h1", 'h2']}}
`
	fm, obs := convertSubBody(yaml)
	if fm != "clash-yaml" || len(obs) != 2 || obs[0]["tag"] != "a'b" {
		t.Fatal("quoted YAML items")
	}
	tr := obs[0]["transport"].(fields)
	if tr["path"] != "/chat" || tr["max_early_data"] != 1024 || tr["headers"].(map[string]string)["Host"] != "cdn.invalid" {
		t.Fatal("WS parent state")
	}
	if !reflect.DeepEqual(obs[1]["transport"].(fields)["host"], []string{"h1", "h2"}) {
		t.Fatal("h2 hosts")
	}
	if _, o := convertSubBody(`"proxies": [{"name": "x", "type": socks5, server: a, port: 1}, {name: "two", type: socks5, server: b, port: 2}]`); len(o) != 2 {
		t.Fatal("flow proxies")
	}
	const xr = `/*head*/{"outbounds":[
 {"tag":"V","protocol":"vless","settings":{"vnext":[{"address":"a","port":"443"},{"address":"b","port":443}]},
 "streamSettings":{"network":"ws","security":"tls","tlsSettings":{"alpn":["h2","h3"]},"wsSettings":{"path":"/chat?ed=2048","headers":{},"host":"cdn.invalid"}}},
 {"tag":"S","protocol":"socks","settings":{"servers":[{"address":"s","port":"1080"}]}},]}`
	fm, obs = convertSubBody("# metadata\n" + base64.StdEncoding.EncodeToString([]byte(xr)))
	if fm != "base64-xray-json" || len(obs) != 3 || obs[0]["tag"] != "V-1" || obs[1]["tag"] != "V-2" || obs[2]["type"] != "socks" {
		t.Fatal("Xray count/tag")
	}
	tr = obs[0]["transport"].(fields)
	if tr["headers"].(map[string]string)["Host"] != "cdn.invalid" || tr["max_early_data"] != 2048 || tr["path"] != "/chat" || len(obs[0]["tls"].(fields)["alpn"].([]string)) != 2 {
		t.Fatal("Xray transport")
	}
	const sip = `{"servers":[{"server":"a","server_port":"443","method":"none"}]}`
	fm, obs = convertSubBody(base64.RawURLEncoding.EncodeToString([]byte(sip)))
	if fm != "base64-sip008-json" || len(obs) != 1 || obs[0]["server_port"] != 443 {
		t.Fatal("SIP008 detection")
	}
	for _, bad := range []string{`"text"`, `"0"`, "-2", "65536", "0.2", "true"} {
		for _, src := range []string{sip, xr} {
			if c := convertSubscription(strings.Replace(src, `"443"`, bad, 1), true); c.failed == 0 {
				t.Errorf("accepted invalid port %s", bad)
			}
		}
	}
	for _, network := range []string{"xhttp", "splithttp"} {
		if c := convertSubscription(strings.Replace(xr, `"ws"`, fmt.Sprintf("%q", network), 1), true); c.failed == 0 || !strings.Contains(c.reason, "XHTTP") {
			t.Fatal("XHTTP degraded")
		}
		if parseShareURI("vless://id@a.invalid?type="+network) != nil {
			t.Fatal("XHTTP URI degraded")
		}
	}
	fm, obs = convertSubBody(`[{"type":"socks"},{"type":"socks"},{"type":"socks","tag":"socks #3"},{"type":"socks"}]`)
	if fm != "sing-box-json" || len(obs) != 4 || obs[3]["tag"] != "socks #4" {
		t.Fatal("tag numbering")
	}
}
func TestShareTransportVariants(t *testing.T) {
	for _, typ := range []string{"vless", "trojan", "anytls", "hy2", "https"} {
		node := parseShareURI(typ + "://id@a.invalid:80?alpn=h2%2Ch3")
		if node == nil || !reflect.DeepEqual(node["tls"].(fields)["alpn"], []string{"h2", "h3"}) {
			t.Errorf("%s ALPN", typ)
		}
	}
	vm := base64.RawStdEncoding.EncodeToString([]byte(`{"add":"a","port":"443","net":"h2","tls":"true","alpn":"h2,h3","host":"cdn.invalid"}`))
	ob := parseShareURI("vmess://" + vm + "#display")
	if ob["tag"] != "display" || ob["transport"].(fields)["type"] != "http" || ob["tls"].(fields)["alpn"] == nil {
		t.Fatal("VMess variant")
	}
	ob = parseShareURI("hy2://a.invalid:100-200,300?upmbps=20&downmbps=40")
	if ob["up_mbps"] != 20 || ob["down_mbps"] != 40 || !reflect.DeepEqual(ob["server_ports"], []string{"100:200", "300"}) {
		t.Fatal("HY2 range")
	}
	ob = parseShareURI("vless://id@a.invalid?type=grpc&path=%2Frpc")
	if ob["transport"].(fields)["service_name"] != "rpc" {
		t.Fatal("gRPC path fallback")
	}
	ob = parseShareURI("trojan://id@a.invalid?type=ws&wsHost=cdn.invalid&path=%2Fchat%3Fed%3D2048")
	tr := ob["transport"].(fields)
	if tr["max_early_data"] != 2048 || tr["path"] != "/chat" || tr["headers"].(map[string]string)["Host"] != "cdn.invalid" {
		t.Fatal("WS early data")
	}
	if parseShareURI("socks://:1080") != nil || parseShareURI("http://a.invalid:70000") != nil {
		t.Fatal("invalid host or port")
	}
}

func TestCacheConflictAndPartialFailure(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd}
	fixture(t, wd, "config.json", `{/*note*/"route":{"rule_set":[{"type":"local","tag":["foo","bar"],"path":"./source/{tag}.json"},]},}`)
	fixture(t, wd, "configs/game.json", `{"route":{"rule_set":[{"type":"local","path":"source/game.json"}]}}`)
	old := fixture(t, wd, "source/feed.json", "keep")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "proxies:\n  - {name: ok, type: socks5, server: a, port: 1}\n")
		if r.URL.Path == "/partial" {
			fmt.Fprint(w, "  - {name: bad, type: socks5, server: a, port: invalid}\n")
		}
	}))
	defer srv.Close()
	const api = "/api/sub/fetch"
	for _, path := range []string{"config.json", "configs/game.json", "source/../config.json", "source/foo.json", "source/bar.json", "source/game.json"} {
		expect(t, request(a, api, fields{"url": srv.URL, "savePath": path}), 409)
	}
	body := fields{"url": srv.URL + "/partial", "tag": "feed"}
	res := expect(t, request(a, api, body), 422)
	if res["failed"] != float64(1) || res["total"] != float64(2) || contents(t, old) != "keep" {
		t.Fatal("partial overwrite")
	}
	body["url"] = srv.URL
	fixture(t, wd, ".editor-backups", "no")
	expect(t, request(a, api, body), 500)
	if contents(t, old) != "keep" {
		t.Fatal("cache overwritten without backup")
	}
}
func TestCacheNewestRequestWins(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd}
	path := fixture(t, wd, "source/x.json", "prev")
	slow, release := make(chan struct{}), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/old" {
			close(slow)
			<-release
		}
		fmt.Fprintf(w, `[{"type":"socks","tag":"%s"}]`, r.URL.Path)
	}))
	defer srv.Close()
	const api = "/api/sub/fetch"
	result := make(chan *httptest.ResponseRecorder, 1)
	go func() { result <- request(a, api, fields{"url": srv.URL + "/old", "savePath": "./source/x.json"}) }()
	select {
	case <-slow:
	case <-time.After(3 * time.Second):
		close(release)
		t.Fatal("request blocked")
	}
	newer := request(a, api, fields{"url": srv.URL + "/new", "tag": "x"})
	close(release)
	expect(t, newer, 200)
	expect(t, <-result, 409)
	files, err := os.ReadDir(filepath.Join(wd, ".editor-backups"))
	if err != nil || len(files) != 1 || !strings.Contains(contents(t, path), "/new") || len(a.fetches) != 0 {
		t.Fatal("stale response or leaked reservation")
	}
}
func TestDirectAndProxyRetry(t *testing.T) {
	wd := t.TempDir()
	a := &appState{workDir: wd}
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, `[{"type":"socks","tag":"via-proxy"}]`) }))
	defer proxy.Close()
	u, _ := url.Parse(proxy.URL)
	fixture(t, wd, "config.json", fmt.Sprintf(`{"inbounds":[{"type":"mixed","listen_port":%s}]}`, u.Port()))
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/auth" {
			w.WriteHeader(401)
		} else {
			w.WriteHeader(503)
		}
	}))
	defer origin.Close()
	const api = "/api/sub/fetch"
	expect(t, request(a, api, fields{"url": origin.URL}), 200)
	expect(t, request(a, api, fields{"url": origin.URL + "/auth"}), 502)
	expect(t, request(a, api, fields{"url": origin.URL, "proxyUrl": "direct"}), 502)
	expect(t, request(a, api, fields{"url": origin.URL, "proxyUrl": "auto"}), 200)
}
