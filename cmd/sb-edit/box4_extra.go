package main

import (
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

var cgnat8Re = regexp.MustCompile(`(^|[\s"'=(])100\.0\.0\.0/8($|[\s"')])`)

func (a *appState) handleBox4Extra(w http.ResponseWriter, r *http.Request, wd string) {
	if runtime.GOOS == "windows" && strings.TrimSpace(a.explicitBoxRoot) == "" {
		sendJSON(w, 200, map[string]any{"available": false})
		return
	}
	br := detectBoxRoot(wd, a.explicitBoxRoot)
	tp := filepath.Join(br, "scripts", "tproxy.conf")
	b, err := os.ReadFile(tp)
	if err != nil {
		sendJSON(w, 200, map[string]any{"available": false})
		return
	}
	txt := string(b)
	kv := parseShellKV(txt)
	v4 := kv["BYPASS_IPv4_LIST"]
	if v4 == "" {
		v4 = kv["BYPASS_IPV4"]
	}
	hasIssue := cgnat8Re.MatchString(v4)
	if r.URL.Path == "/api/box4/fix-cgnat" && r.Method == http.MethodPost {
		if !hasIssue {
			sendJSON(w, 200, map[string]any{"ok": true, "message": "tproxy.conf 已放行 Tailscale 网段，无需修改"})
			return
		}
		_ = os.WriteFile(tp+".bak", b, 0644)
		next := cgnat8Re.ReplaceAllString(txt, "${1}100.0.0.0/10 100.128.0.0/9${2}")
		if err := atomicWritePreservingMeta(tp, []byte(next)); err != nil {
			sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		sendJSON(w, 200, map[string]any{"ok": true, "message": "已修复 tproxy.conf（拆分 100.0.0.0/8 放行 Tailscale 100.64.0.0/10）"})
		return
	}
	sendJSON(w, 200, map[string]any{
		"available": true, "tproxyConf": tp, "hasTailscaleCgnatIssue": hasIssue,
		"bypassIpv4": v4, "blockQuic": kv["BLOCK_QUIC"] == "1", "perfMode": kv["PERFORMANCE_MODE"] == "1",
	})
}
