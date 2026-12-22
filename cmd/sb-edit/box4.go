package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

type box4Info struct {
	Variant         string            `json:"variant"`
	ConfigFile      string            `json:"configFile"`
	BinName         string            `json:"binName"`
	ProxyMode       string            `json:"proxyMode"`
	ProxyMethod     string            `json:"proxyMethod"`
	RawProxyModeNum *int              `json:"rawProxyModeNum,omitempty"`
	TproxyPort      *int              `json:"tproxyPort"`
	RedirPort       *int              `json:"redirPort"`
	TunDevice       string            `json:"tunDevice"`
	IPv6            *bool             `json:"ipv6"`
	Raw             map[string]string `json:"raw"`
}

func parseShellKV(content string) map[string]string {
	out := map[string]string{}
	content = strings.TrimPrefix(content, "\uFEFF")
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	for i := 0; i < len(lines); i++ {
		line := strings.TrimSpace(lines[i])
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") || strings.HasPrefix(line, "[") {
			continue
		}
		line = strings.TrimSpace(strings.TrimPrefix(line, "export "))
		idx := strings.IndexByte(line, '=')
		if idx <= 0 {
			continue
		}
		k := strings.TrimSpace(line[:idx])
		v := strings.TrimSpace(line[idx+1:])
		if len(v) > 0 && (v[0] == '"' || v[0] == '\'') {
			q := v[0]
			var buf strings.Builder
			closed := false
			j := 1
			for {
				for ; j < len(v); j++ {
					ch := v[j]
					if q == '"' && ch == '\\' && j+1 < len(v) {
						j++
						buf.WriteByte(v[j])
						continue
					}
					if ch == q {
						closed = true
						break
					}
					buf.WriteByte(ch)
				}
				if closed || i+1 >= len(lines) {
					break
				}
				buf.WriteByte(' ')
				i++
				v = lines[i]
				j = 0
			}
			out[k] = strings.TrimSpace(buf.String())
		} else {
			if hi := strings.IndexByte(v, '#'); hi >= 0 {
				v = strings.TrimSpace(v[:hi])
			}
			out[k] = v
		}
	}
	return out
}

func parseIntPtr(s string) *int {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	if n, err := strconv.Atoi(s); err == nil {
		return &n
	}
	return nil
}

func detectBoxRoot(workDir, explicitBoxRoot string) string {
	for _, b := range []string{explicitBoxRoot, filepath.Dir(workDir), "/data/adb/box", "/data/adb/box4"} {
		b = strings.TrimSpace(b)
		if b == "" {
			continue
		}
		for _, probe := range []string{
			filepath.Join(b, "scripts", "box.service"),
			filepath.Join(b, "settings.ini"),
			filepath.Join(b, "scripts", "box.config"),
			filepath.Join(b, "scripts", "tproxy.conf"),
		} {
			if _, err := os.Stat(probe); err == nil {
				return b
			}
		}
	}
	if strings.EqualFold(filepath.Base(workDir), "sing-box") {
		return filepath.Dir(workDir)
	}
	return "/data/adb/box"
}

func detectBox4(workDir, explicitBoxRoot string) *box4Info {
	if runtime.GOOS == "windows" && strings.TrimSpace(explicitBoxRoot) == "" {
		return nil
	}
	br := detectBoxRoot(workDir, explicitBoxRoot)
	m := map[string]string{}
	variant, cfgFile := "box4magisk", ""
	for _, p := range []struct{ path, vr string }{
		{filepath.Join(br, "scripts", "tproxy.conf"), "box4magisk"},
		{filepath.Join(br, "scripts", "box.config"), "box4magisk"},
		{filepath.Join(br, "settings.ini"), "bfr"},
	} {
		if b, err := os.ReadFile(p.path); err == nil {
			if cfgFile == "" {
				cfgFile, variant = p.path, p.vr
			}
			for k, val := range parseShellKV(string(b)) {
				if _, exists := m[k]; !exists {
					m[k] = val
				}
			}
		}
	}
	if cfgFile == "" {
		return nil
	}
	bn := m["bin_name"]
	if bn == "" {
		bn = m["BIN_NAME"]
	}
	if bn == "" {
		bn = "sing-box"
	}
	pm := strings.ToLower(strings.TrimSpace(m["proxy_mode"]))
	if pm == "" {
		if m["APP_PROXY_ENABLE"] == "1" {
			pm = strings.ToLower(strings.TrimSpace(m["APP_PROXY_MODE"]))
		}
		if pm == "" {
			pm = "blacklist"
		}
	}
	rawModeNum := parseIntPtr(m["PROXY_MODE"])
	mtd := strings.ToUpper(strings.TrimSpace(m["proxy_method"]))
	if mtd == "" {
		switch strings.TrimSpace(m["PROXY_MODE"]) {
		case "2":
			mtd = "REDIRECT"
		case "3":
			mtd = "CORE"
		default:
			mtd = "TPROXY"
		}
	}
	tp := parseIntPtr(m["tproxy_port"])
	if tp == nil {
		tp = parseIntPtr(m["PROXY_TCP_PORT"])
	}
	rp := parseIntPtr(m["redir_port"])
	if rp == nil {
		rp = parseIntPtr(m["REDIR_PORT"])
	}
	td := m["tun_device"]
	if td == "" {
		td = "tun0"
	}
	var iv6 *bool
	if val, ok := m["PROXY_IPV6"]; ok {
		b := strings.TrimSpace(val) == "1" || strings.EqualFold(strings.TrimSpace(val), "true")
		iv6 = &b
	} else if val, ok := m["ipv6"]; ok {
		b := strings.EqualFold(strings.TrimSpace(val), "true") || strings.TrimSpace(val) == "1"
		iv6 = &b
	}
	return &box4Info{variant, cfgFile, bn, pm, mtd, rawModeNum, tp, rp, td, iv6, m}
}
