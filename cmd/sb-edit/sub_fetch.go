package main

import (
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"time"
)

func (a *appState) handleSubFetch(w http.ResponseWriter, r *http.Request, wd string) {
	var body struct{ URL, SavePath, ProxyURL, Tag string }
	if err := readJSONBody(r, &body); err != nil { sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()}); return }
	u := strings.TrimSpace(body.URL)
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		sendJSON(w, 400, map[string]any{"ok": false, "error": "订阅链接须以 http:// 或 https:// 开头"}); return
	}
	tr := &http.Transport{TLSClientConfig: &tls.Config{}}
	if ps := strings.TrimSpace(body.ProxyURL); ps != "" {
		if pu, err := url.Parse(ps); err == nil { tr.Proxy = http.ProxyURL(pu) }
	}
	req, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil { sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()}); return }
	req.Header.Set("User-Agent", "sing-box/1.15.0 (sb-edit)")
	resp, err := (&http.Client{Transport: tr, Timeout: 25 * time.Second}).Do(req)
	if err != nil { sendJSON(w, 502, map[string]any{"ok": false, "error": "拉取失败: " + err.Error()}); return }
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		sendJSON(w, 502, map[string]any{"ok": false, "error": fmt.Sprintf("订阅服务器返回 HTTP %d", resp.StatusCode)}); return
	}
	rb, err := io.ReadAll(io.LimitReader(resp.Body, 12*1024*1024))
	if err != nil { sendJSON(w, 502, map[string]any{"ok": false, "error": err.Error()}); return }
	ui := resp.Header.Get("Subscription-Userinfo")
	fm, obs := convertSubBody(string(rb))
	if len(obs) == 0 {
		sendJSON(w, 422, map[string]any{"ok": false, "error": "未解析出有效节点（支持 sing-box / Clash YAML / Base64 / 分享链接）"}); return
	}
	pl, _ := json.MarshalIndent(map[string]any{"outbounds": obs}, "", "  ")
	out := ""
	if strings.TrimSpace(ui) != "" { out = "# " + strings.TrimSpace(ui) + "\n" }
	out += string(pl) + "\n"
	rel := strings.TrimSpace(body.SavePath)
	if rel == "" && body.Tag != "" { rel = "source/" + filepath.Base(body.Tag) + ".json" }
	if rel != "" {
		full, err := resolveSafePath(wd, strings.TrimPrefix(rel, "./"))
		if err != nil { sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()}); return }
		if err := atomicWritePreservingMeta(full, []byte(out)); err != nil {
			sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()}); return
		}
	}
	sendJSON(w, 200, map[string]any{"ok": true, "format": fm, "nodeCount": len(obs), "meta": parseUserinfoHeader(ui), "savedPath": rel, "content": out})
}
