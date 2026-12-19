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
var intranetArrRe = regexp.MustCompile(`(?m)^\s*intranet=\(([^)]*)\)`)

func extractBox4BypassIPv4(txt string) string {
	kv := parseShellKV(txt)
	if v4 := kv["BYPASS_IPv4_LIST"]; v4 != "" {
		return v4
	}
	if v4 := kv["BYPASS_IPV4"]; v4 != "" {
		return v4
	}
	if m := intranetArrRe.FindStringSubmatch(txt); len(m) == 2 {
		return strings.Join(strings.Fields(m[1]), " ")
	}
	return ""
}

func locateBox4CgnatFile(br string) (string, []byte, string) {
	candidates := []string{
		filepath.Join(br, "scripts", "tproxy.conf"),
		filepath.Join(br, "scripts", "box.config"),
	}
	for _, p := range candidates {
		if b, err := os.ReadFile(p); err == nil {
			txt := string(b)
			if v4 := extractBox4BypassIPv4(txt); v4 != "" || strings.HasSuffix(p, "tproxy.conf") {
				return p, b, v4
			}
		}
	}
	return "", nil, ""
}

func (a *appState) handleBox4Extra(w http.ResponseWriter, r *http.Request, wd string) {
	if runtime.GOOS == "windows" && strings.TrimSpace(a.explicitBoxRoot) == "" {
		sendJSON(w, 200, map[string]any{"available": false})
		return
	}
	br := detectBoxRoot(wd, a.explicitBoxRoot)
	tp, b, v4 := locateBox4CgnatFile(br)
	if tp == "" {
		sendJSON(w, 200, map[string]any{"available": false})
		return
	}
	txt := string(b)
	kv := parseShellKV(txt)
	hasIssue := cgnat8Re.MatchString(v4)
	baseName := filepath.Base(tp)
	if r.URL.Path == "/api/box4/fix-cgnat" && r.Method == http.MethodPost {
		if !hasIssue {
			sendJSON(w, 200, map[string]any{"ok": true, "message": baseName + " 已放行 Tailscale 网段，无需修改"})
			return
		}
		_ = os.WriteFile(tp+".bak", b, 0644)
		next := cgnat8Re.ReplaceAllString(txt, "${1}100.0.0.0/10 100.128.0.0/9${2}")
		if err := atomicWritePreservingMeta(tp, []byte(next)); err != nil {
			sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		sendJSON(w, 200, map[string]any{"ok": true, "message": "已修复 " + baseName + "（拆分 100.0.0.0/8 放行 Tailscale 100.64.0.0/10）"})
		return
	}
	sendJSON(w, 200, map[string]any{
		"available": true, "tproxyConf": tp, "hasTailscaleCgnatIssue": hasIssue,
		"bypassIpv4": v4, "blockQuic": kv["BLOCK_QUIC"] == "1", "perfMode": kv["PERFORMANCE_MODE"] == "1",
	})
}
