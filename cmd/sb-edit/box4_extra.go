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
var cgnat8QuotedRe = regexp.MustCompile(`(["'])100\.0\.0\.0/8(["'])`)
var intranetArrRe = regexp.MustCompile(`(?m)^\s*intranet=\(([^)]*)\)`)
var safeAppListRe = regexp.MustCompile(`^[A-Za-z0-9._: \t-]*$`)

var allowedBox4Keys = map[string]bool{
	"PROXY_MODE":        true,
	"PROXY_IPV6":        true,
	"PERFORMANCE_MODE":  true,
	"BLOCK_QUIC":        true,
	"DNS_HIJACK_ENABLE": true,
	"APP_PROXY_ENABLE":  true,
	"APP_PROXY_MODE":    true,
	"BYPASS_APPS_LIST":  true,
	"PROXY_APPS_LIST":   true,
}

func formatValidatedBox4Value(key string, val any) (string, error) {
	switch key {
	case "PROXY_MODE":
		n, err := strconv.Atoi(strings.TrimSpace(fmt.Sprint(val)))
		if err != nil || n < 0 || n > 3 {
			return "", fmt.Errorf("invalid PROXY_MODE: %v", val)
		}
		return strconv.Itoa(n), nil
	case "PROXY_IPV6", "PERFORMANCE_MODE", "BLOCK_QUIC", "DNS_HIJACK_ENABLE", "APP_PROXY_ENABLE":
		switch v := val.(type) {
		case bool:
			if v {
				return "1", nil
			}
			return "0", nil
		case float64:
			if int(v) != 0 {
				return "1", nil
			}
			return "0", nil
		case int:
			if v != 0 {
				return "1", nil
			}
			return "0", nil
		default:
			s := strings.ToLower(strings.TrimSpace(fmt.Sprint(v)))
			if s == "1" || s == "true" {
				return "1", nil
			}
			if s == "0" || s == "false" {
				return "0", nil
			}
			return "", fmt.Errorf("invalid boolean value for %s: %v", key, val)
		}
	case "APP_PROXY_MODE":
		s := strings.ToLower(strings.TrimSpace(fmt.Sprint(val)))
		if s != "blacklist" && s != "whitelist" {
			return "", fmt.Errorf("invalid APP_PROXY_MODE: %q", s)
		}
		return "\"" + s + "\"", nil
	case "BYPASS_APPS_LIST", "PROXY_APPS_LIST":
		s := strings.TrimSpace(fmt.Sprint(val))
		if strings.ContainsAny(s, "\r\n") || !safeAppListRe.MatchString(s) {
			return "", fmt.Errorf("invalid characters in %s (only package names and spaces allowed)", key)
		}
		return "\"" + s + "\"", nil
	}
	return "", fmt.Errorf("disallowed box4 key: %s", key)
}

func replaceShellKVLine(txt, key, formatted string) string {
	re := regexp.MustCompile(`(?m)^(\s*(?:export\s+)?` + regexp.QuoteMeta(key) + `\s*=).*$`)
	if re.MatchString(txt) {
		return re.ReplaceAllStringFunc(txt, func(match string) string {
			if eq := strings.IndexByte(match, '='); eq >= 0 {
				return match[:eq+1] + formatted
			}
			return match
		})
	}
	return strings.TrimRight(txt, " \t\r\n") + "\n" + key + "=" + formatted + "\n"
}

func rewriteCgnatInBox4Text(txt string) string {
	lines := strings.Split(txt, "\n")
	inTarget := false
	for i, line := range lines {
		trim := strings.TrimSpace(line)
		if strings.HasPrefix(trim, "#") {
			continue
		}
		if strings.Contains(trim, "BYPASS_IPv4_LIST=") || strings.Contains(trim, "BYPASS_IPV4=") || strings.HasPrefix(trim, "intranet=") {
			inTarget = true
		}
		if inTarget && cgnat8Re.MatchString(line) {
			line = cgnat8QuotedRe.ReplaceAllString(line, `${1}100.0.0.0/10${2} ${1}100.128.0.0/9${2}`)
			line = cgnat8Re.ReplaceAllString(line, `${1}100.0.0.0/10 100.128.0.0/9${2}`)
			lines[i] = line
		}
		if inTarget {
			// End of single-line assignment or closing quote/paren
			if strings.Contains(trim, ")") || (strings.Count(trim, "\"")%2 == 0 && !strings.HasSuffix(trim, "\\")) {
				if !(strings.HasPrefix(trim, "intranet=") && !strings.Contains(trim, ")")) {
					inTarget = false
				}
			}
		}
	}
	return strings.Join(lines, "\n")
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
	isPostAction := r.URL.Path == "/api/box4/fix-cgnat" || r.URL.Path == "/api/box4/update"
	if isPostAction && r.Method != http.MethodPost {
		sendJSON(w, 405, map[string]any{"ok": false, "error": "Method not allowed"})
		return
	}
	if r.URL.Path == "/api/box4/extra" && r.Method != http.MethodGet {
		sendJSON(w, 405, map[string]any{"ok": false, "error": "Method not allowed"})
		return
	}
	if isPostAction {
		a.box4Mu.Lock()
		defer a.box4Mu.Unlock()
	}

	if runtime.GOOS == "windows" && strings.TrimSpace(a.explicitBoxRoot) == "" {
		if isPostAction {
			sendJSON(w, 200, map[string]any{"ok": false, "available": false, "error": "当前环境未检测到 box4"})
		} else {
			sendJSON(w, 200, map[string]any{"available": false})
		}
		return
	}
	br := detectBoxRoot(wd, a.explicitBoxRoot)
	tp, b, v4 := locateBox4CgnatFile(br)
	if tp == "" {
		if isPostAction {
			sendJSON(w, 200, map[string]any{"ok": false, "available": false, "error": "未找到 tproxy.conf 或 box.config"})
		} else {
			sendJSON(w, 200, map[string]any{"available": false})
		}
		return
	}
	txt := strings.ReplaceAll(string(b), "\r\n", "\n")
	kv := parseShellKV(txt)
	hasIssue := cgnat8Re.MatchString(v4)
	baseName := filepath.Base(tp)

	if r.URL.Path == "/api/box4/fix-cgnat" {
		if !hasIssue {
			sendJSON(w, 200, map[string]any{"ok": true, "message": baseName + " 已放行 Tailscale 网段，无需修改"})
			return
		}
		_ = os.WriteFile(tp+".bak", b, 0644)
		next := rewriteCgnatInBox4Text(txt)
		if err := atomicWritePreservingMeta(tp, []byte(next)); err != nil {
			sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		sendJSON(w, 200, map[string]any{"ok": true, "message": "已修复 " + baseName + "（拆分 100.0.0.0/8 放行 Tailscale 100.64.0.0/10）"})
		return
	}

	if r.URL.Path == "/api/box4/update" {
		var patch map[string]any
		if err := readJSONBody(r, &patch); err != nil {
			sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		validated := map[string]string{}
		for k, val := range patch {
			if !allowedBox4Keys[k] {
				continue
			}
			formatted, err := formatValidatedBox4Value(k, val)
			if err != nil {
				sendJSON(w, 400, map[string]any{"ok": false, "error": err.Error()})
				return
			}
			validated[k] = formatted
		}
		if pmFmt, ok := validated["PROXY_MODE"]; ok && pmFmt == "3" && kv["PROXY_MODE"] != "3" && runtime.GOOS != "windows" {
			tproxyScript := filepath.Join(br, "scripts", "box.tproxy")
			if _, err := os.Stat(tproxyScript); err == nil {
				_, _ = runShellScript(tproxyScript, "stop")
			}
		}
		_ = os.WriteFile(tp+".bak", b, 0644)
		next := txt
		for k, formatted := range validated {
			next = replaceShellKVLine(next, k, formatted)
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
	isTruthy := func(s string) bool {
		t := strings.ToLower(strings.TrimSpace(s))
		return t == "1" || t == "true"
	}
	sendJSON(w, 200, map[string]any{
		"available":              true,
		"tproxyConf":             tp,
		"hasTailscaleCgnatIssue": hasIssue,
		"bypassIpv4":             v4,
		"blockQuic":              isTruthy(kv["BLOCK_QUIC"]),
		"perfMode":               isTruthy(kv["PERFORMANCE_MODE"]),
		"proxyMode":              proxyMode,
		"proxyIpv6":              proxyIpv6,
		"appProxyEnable":         isTruthy(kv["APP_PROXY_ENABLE"]),
		"appProxyMode":           appMode,
		"bypassAppsList":         kv["BYPASS_APPS_LIST"],
		"proxyAppsList":          kv["PROXY_APPS_LIST"],
	})
}
