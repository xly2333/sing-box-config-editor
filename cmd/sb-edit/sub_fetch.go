package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"time"
)

func detectLocalInboundProxy(wd string, configs ...string) string {
	name := "config.json"
	if len(configs) > 0 && strings.TrimSpace(configs[0]) != "" {
		name = configs[0]
	}
	path, err := resolveSafeFilePath(wd, name)
	if err != nil {
		return ""
	}
	b, err := readLimited(path)
	if err != nil {
		return ""
	}
	var cfg struct {
		Inbounds []struct {
			Type       string `json:"type"`
			ListenPort int    `json:"listen_port"`
		} `json:"inbounds"`
	}
	if err := decodeJSONC(b, &cfg); err != nil {
		return ""
	}
	for _, want := range []string{"mixed", "http", "socks"} {
		for _, inb := range cfg.Inbounds {
			if strings.EqualFold(inb.Type, want) && inb.ListenPort > 0 && inb.ListenPort <= 65535 {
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

func doSubHTTPGet(ctx context.Context, targetURL, proxySpec string) (*http.Response, []byte, error) {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	defer tr.CloseIdleConnections()
	tr.Proxy = nil
	if proxySpec != "" {
		pu, err := url.Parse(proxySpec)
		if err != nil || (pu.Scheme != "http" && pu.Scheme != "https" && pu.Scheme != "socks5" && pu.Scheme != "socks5h") || pu.Host == "" {
			return nil, nil, errors.New("无效的代理 URL")
		}
		tr.Proxy = http.ProxyURL(pu)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, nil, errors.New("无效的订阅地址")
	}
	req.Header.Set("User-Agent", "sing-box/1.15.0 (sb-edit)")
	resp, err := (&http.Client{Transport: tr, Timeout: 25 * time.Second}).Do(req)
	if err != nil {
		var uerr *url.Error
		if errors.As(err, &uerr) {
			err = uerr.Err
		}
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
		URL        string `json:"url"`
		ConfigFile string `json:"configFile"`
		SavePath   string `json:"savePath"`
		ProxyURL   string `json:"proxyUrl"`
		Tag        string `json:"tag"`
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

	if body.ConfigFile != "" {
		if _, err := resolveSafeFilePath(wd, body.ConfigFile); err != nil {
			apiError(w, 400, err)
			return
		}
	}
	rel := strings.TrimSpace(body.SavePath)
	if rel == "" && body.Tag != "" {
		rel = "source/" + filepath.Base(body.Tag) + ".json"
	}
	var full string
	var reservation *cacheReservation
	if rel != "" {
		var err error
		full, err = resolveSafeFilePath(wd, rel)
		if err != nil {
			apiError(w, 400, err)
			return
		}
		if reservation, err = a.reserveCache(wd, full); err != nil {
			cacheError(w, err)
			return
		}
		defer func() { _ = a.finishCache(wd, full, reservation, nil) }()
	}
	ps := strings.TrimSpace(body.ProxyURL)
	fallback := ps == ""
	if strings.EqualFold(ps, "direct") {
		ps = ""
	}
	if strings.EqualFold(ps, "auto") {
		ps = detectLocalInboundProxy(wd, body.ConfigFile)
		if ps == "" {
			apiError(w, 400, errors.New("没有可用的本地代理入站"))
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	resp, rb, err := doSubHTTPGet(ctx, u, ps)
	if err != nil && fallback && retrySub(resp, err) && ctx.Err() == nil {
		if proxy := detectLocalInboundProxy(wd, body.ConfigFile); proxy != "" {
			resp, rb, err = doSubHTTPGet(ctx, u, proxy)
		}
	}
	if err != nil {
		status := 502
		if strings.HasPrefix(err.Error(), "无效的") {
			status = 400
		}
		if resp == nil && status == 502 {
			err = errors.New("订阅网络请求失败")
		}
		apiError(w, status, err)
		return
	}
	ui := resp.Header.Get("Subscription-Userinfo")
	result := convertSubscription(string(rb), true)
	fm, obs := result.format, result.nodes
	if len(obs) == 0 || result.failed > 0 {
		sendJSON(w, 422, map[string]any{"rel": rel, "ok": false, "format": fm, "total": len(obs) + result.failed, "failed": result.failed, "nodeCount": len(obs), "error": firstNonEmpty(result.reason, "未解析出完整的有效订阅，未覆盖原快照")})
		return
	}
	pl, err := json.MarshalIndent(map[string]any{"outbounds": obs}, "", "  ")
	if err != nil {
		apiError(w, 500, err)
		return
	}
	out := ""
	if strings.TrimSpace(ui) != "" {
		out = "# " + strings.TrimSpace(ui) + "\n"
	}
	out += string(pl) + "\n"
	if full != "" {
		if err := a.finishCache(wd, full, reservation, []byte(out)); err != nil {
			cacheError(w, err)
			return
		}
	}
	sendJSON(w, 200, map[string]any{"ok": true, "format": fm, "nodeCount": len(obs), "meta": parseUserinfoHeader(ui), "savedPath": rel, "content": out})
}

func retrySub(resp *http.Response, err error) bool {
	if resp != nil {
		switch resp.StatusCode {
		case 408, 429, 500, 502, 503, 504:
			return true
		}
		if resp.StatusCode >= 300 {
			return false
		}
	}
	var network net.Error
	return errors.As(err, &network) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF)
}
