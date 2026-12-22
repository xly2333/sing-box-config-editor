package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func stripJSONCComments(src string) string {
	var out strings.Builder
	out.Grow(len(src))
	inStr, escaped := false, false
	for i := 0; i < len(src); i++ {
		ch := src[i]
		if inStr {
			out.WriteByte(ch)
			if escaped {
				escaped = false
			} else if ch == '\\' {
				escaped = true
			} else if ch == '"' {
				inStr = false
			}
			continue
		}
		if ch == '"' {
			inStr = true
			out.WriteByte(ch)
			continue
		}
		if ch == '/' && i+1 < len(src) && src[i+1] == '/' {
			for i < len(src) && src[i] != '\n' {
				i++
			}
			if i < len(src) {
				out.WriteByte('\n')
			}
			continue
		}
		if ch == '/' && i+1 < len(src) && src[i+1] == '*' {
			i += 2
			for i+1 < len(src) && !(src[i] == '*' && src[i+1] == '/') {
				i++
			}
			i++
			continue
		}
		out.WriteByte(ch)
	}
	return out.String()
}

func detectLocalInboundProxy(wd string) string {
	b, err := os.ReadFile(filepath.Join(wd, "config.json"))
	if err != nil {
		return ""
	}
	clean := stripJSONCComments(strings.TrimPrefix(string(b), "\uFEFF"))
	var cfg struct {
		Inbounds []struct {
			Type       string `json:"type"`
			ListenPort int    `json:"listen_port"`
		} `json:"inbounds"`
	}
	if err := json.Unmarshal([]byte(clean), &cfg); err != nil {
		return ""
	}
	for _, want := range []string{"mixed", "http", "socks"} {
		for _, inb := range cfg.Inbounds {
			if strings.EqualFold(inb.Type, want) && inb.ListenPort > 0 {
				if want == "socks" {
					return fmt.Sprintf("socks5://127.0.0.1:%d", inb.ListenPort)
				}
				return fmt.Sprintf("http://127.0.0.1:%d", inb.ListenPort)
			}
		}
	}
	return ""
}

const maxSubResponseBytes = 12 * 1024 * 1024

func doSubHTTPGet(targetURL, proxySpec string) (*http.Response, []byte, error) {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	defer tr.CloseIdleConnections()
	if proxySpec != "" {
		pu, err := url.Parse(proxySpec)
		if err != nil || (pu.Scheme != "http" && pu.Scheme != "https" && pu.Scheme != "socks5" && pu.Scheme != "socks5h") || pu.Host == "" {
			return nil, nil, fmt.Errorf("无效的代理 URL: %s", proxySpec)
		}
		tr.Proxy = http.ProxyURL(pu)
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
	rb, err := io.ReadAll(io.LimitReader(resp.Body, maxSubResponseBytes+1))
	if err != nil {
		return resp, nil, err
	}
	if len(rb) > maxSubResponseBytes {
		return resp, nil, errors.New("订阅响应体积超过 12 MB 上限")
	}
	return resp, rb, nil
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
	bn := "sing-box"
	if b4 := detectBox4(wd, a.explicitBoxRoot); b4 != nil && b4.BinName != "" {
		bn = b4.BinName
	}

	resp, rb, err := doSubHTTPGet(u, ps)
	if err != nil && ps == "" && autoProxy != "" && isProcessRunning(bn) {
		if resp2, rb2, err2 := doSubHTTPGet(u, autoProxy); err2 == nil {
			resp, rb, err = resp2, rb2, nil
		}
	}
	if err != nil {
		status := 502
		if strings.HasPrefix(err.Error(), "无效的代理 URL") {
			status = 400
		}
		sendJSON(w, status, map[string]any{"ok": false, "error": "拉取失败: " + err.Error()})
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
		full, err := resolveSafeFilePath(wd, strings.TrimPrefix(rel, "./"))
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
