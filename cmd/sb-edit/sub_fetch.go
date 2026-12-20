package main

import (
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var localInboundPortRe = regexp.MustCompile(`(?s)"type"\s*:\s*"(mixed|http|socks)"[^}]*?"listen_port"\s*:\s*(\d+)`)

func detectLocalInboundProxy(wd string) string {
	b, err := os.ReadFile(filepath.Join(wd, "config.json"))
	if err != nil {
		return ""
	}
	matches := localInboundPortRe.FindAllStringSubmatch(string(b), -1)
	for _, want := range []string{"mixed", "http", "socks"} {
		for _, m := range matches {
			if len(m) == 3 && strings.EqualFold(m[1], want) {
				if want == "socks" {
					return "socks5://127.0.0.1:" + m[2]
				}
				return "http://127.0.0.1:" + m[2]
			}
		}
	}
	return ""
}

func doSubHTTPGet(targetURL, proxySpec string) (*http.Response, []byte, error) {
	tr := &http.Transport{TLSClientConfig: &tls.Config{}}
	if proxySpec != "" {
		if pu, err := url.Parse(proxySpec); err == nil {
			tr.Proxy = http.ProxyURL(pu)
		}
	}
	req, err := http.NewRequest(http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("User-Agent", "sing-box/1.15.0 (sb-edit)")
	resp, err := (&http.Client{Transport: tr, Timeout: 25 * time.Second}).Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return resp, nil, fmt.Errorf("订阅服务器返回 HTTP %d", resp.StatusCode)
	}
	rb, err := io.ReadAll(io.LimitReader(resp.Body, 12*1024*1024))
	return resp, rb, err
}

func (a *appState) handleSubFetch(w http.ResponseWriter, r *http.Request, wd string) {
	var body struct {
		URL      string `json:"url"`
		SavePath string `json:"savePath"`
		ProxyURL string `json:"proxyUrl"`
		Tag      string `json:"tag"`
	}
	if err := readJSONBody(r, &body); err != nil {
		sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	u := strings.TrimSpace(body.URL)
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		sendJSON(w, 400, map[string]any{"ok": false, "error": "订阅链接须以 http:// 或 https:// 开头"})
		return
	}

	ps := strings.TrimSpace(body.ProxyURL)
	autoProxy := detectLocalInboundProxy(wd)
	if strings.EqualFold(ps, "auto") {
		ps = autoProxy
	}

	resp, rb, err := doSubHTTPGet(u, ps)
	if err != nil && ps == "" && autoProxy != "" && isProcessRunning("sing-box") {
		// Automatic fallback to local mixed/http/socks inbound when direct fetch fails
		if resp2, rb2, err2 := doSubHTTPGet(u, autoProxy); err2 == nil {
			resp, rb, err = resp2, rb2, nil
		}
	}
	if err != nil {
		sendJSON(w, 502, map[string]any{"ok": false, "error": "拉取失败: " + err.Error()})
		return
	}

	ui := resp.Header.Get("Subscription-Userinfo")
	fm, obs := convertSubBody(string(rb))
	if len(obs) == 0 {
		sendJSON(w, 422, map[string]any{"ok": false, "error": "未解析出有效节点（支持 sing-box / Xray / Clash YAML / Base64 / 分享链接）"})
		return
	}
	pl, _ := json.MarshalIndent(map[string]any{"outbounds": obs}, "", "  ")
	out := ""
	if strings.TrimSpace(ui) != "" {
		out = "# " + strings.TrimSpace(ui) + "\n"
	}
	out += string(pl) + "\n"
	rel := strings.TrimSpace(body.SavePath)
	if rel == "" && body.Tag != "" {
		rel = "source/" + filepath.Base(body.Tag) + ".json"
	}
	if rel != "" {
		full, err := resolveSafePath(wd, strings.TrimPrefix(rel, "./"))
		if err != nil {
			sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		if err := atomicWritePreservingMeta(full, []byte(out)); err != nil {
			sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	}
	sendJSON(w, 200, map[string]any{"ok": true, "format": fm, "nodeCount": len(obs), "meta": parseUserinfoHeader(ui), "savedPath": rel, "content": out})
}
