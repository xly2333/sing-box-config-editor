package main

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
)

var cgnat8Re = regexp.MustCompile(`(^|[\s"'=(])100\.0\.0\.0/8($|[\s"')])`)
var intranetArrRe = regexp.MustCompile(`(?m)^\s*intranet=\(([^)]*)\)`)

var allowedBox4Keys = map[string]bool{
	"PROXY_MODE":       true,
	"PROXY_IPV6":       true,
	"PERFORMANCE_MODE": true,
	"BLOCK_QUIC":       true,
	"DNS_HIJACK_ENABLE": true,
	"APP_PROXY_ENABLE": true,
	"APP_PROXY_MODE":   true,
	"BYPASS_APPS_LIST": true,
	"PROXY_APPS_LIST":  true,
}

func replaceShellKVLine(txt, key string, val any) string {
	var formatted string
	switch v := val.(type) {
	case bool:
		if v {
			formatted = "1"
		} else {
			formatted = "0"
		}
	case float64:
		formatted = strconv.Itoa(int(v))
	case int:
		formatted = strconv.Itoa(v)
	default:
		s := strings.ReplaceAll(fmt.Sprint(v), "\"", "\\\"")
		formatted = "\"" + s + "\""
	}
	re := regexp.MustCompile(`(?m)^(\s*` + regexp.QuoteMeta(key) + `\s*=).*$`)
	if re.MatchString(txt) {
		return re.ReplaceAllString(txt, "${1}"+formatted)
	}
	return strings.TrimRight(txt, " \t\r\n") + "\n" + key + "=" + formatted + "\n"
}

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
	txt := strings.ReplaceAll(string(b), "\r\n", "\n")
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

	if r.URL.Path == "/api/box4/update" && r.Method == http.MethodPost {
		var patch map[string]any
		if err := readJSONBody(r, &patch); err != nil {
			sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		// Clean up active iptables TPROXY rules BEFORE switching PROXY_MODE to 3 (Core mode)
		if pmVal, ok := patch["PROXY_MODE"]; ok && fmt.Sprint(pmVal) == "3" && kv["PROXY_MODE"] != "3" && runtime.GOOS != "windows" {
			tproxyScript := filepath.Join(br, "scripts", "box.tproxy")
			if _, err := os.Stat(tproxyScript); err == nil {
				_, _ = runShellScript(tproxyScript, "stop")
			}
		}
		_ = os.WriteFile(tp+".bak", b, 0644)
		next := txt
		for k, val := range patch {
			if allowedBox4Keys[k] {
				next = replaceShellKVLine(next, k, val)
			}
		}
		if err := atomicWritePreservingMeta(tp, []byte(next)); err != nil {
			sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		sendJSON(w, 200, map[string]any{"ok": true, "message": "已更新 " + baseName + " 设置"})
		return
	}

	proxyMode, _ := strconv.Atoi(kv["PROXY_MODE"])
	proxyIpv6, _ := strconv.Atoi(kv["PROXY_IPV6"])
	appMode := kv["APP_PROXY_MODE"]
	if appMode == "" {
		appMode = "blacklist"
	}
	sendJSON(w, 200, map[string]any{
		"available":              true,
		"tproxyConf":             tp,
		"hasTailscaleCgnatIssue": hasIssue,
		"bypassIpv4":             v4,
		"blockQuic":              kv["BLOCK_QUIC"] == "1",
		"perfMode":               kv["PERFORMANCE_MODE"] == "1",
		"proxyMode":              proxyMode,
		"proxyIpv6":              proxyIpv6,
		"appProxyEnable":         kv["APP_PROXY_ENABLE"] == "1",
		"appProxyMode":           appMode,
		"bypassAppsList":         kv["BYPASS_APPS_LIST"],
		"proxyAppsList":          kv["PROXY_APPS_LIST"],
	})
}
