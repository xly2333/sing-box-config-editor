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
	if root := strings.TrimSpace(explicitBoxRoot); root != "" {
		return filepath.Clean(root)
	}
	for _, b := range []string{filepath.Dir(workDir), "/data/adb/box", "/data/adb/box4"} {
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
	snap, err := readBoxSnapshot(br)
	if err != nil || len(snap.files) == 0 {
		return nil
	}
	m := snap.values
	cfgFile := snap.files[0].path
	variant := "box4magisk"
	if filepath.Base(cfgFile) == "settings.ini" {
		variant = "bfr"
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
		if flag := boxBool(m["APP_PROXY_ENABLE"]); flag != nil && *flag {
			pm = strings.ToLower(strings.TrimSpace(m["APP_PROXY_MODE"]))
		}
		if pm == "" {
			pm = "blacklist"
		}
	}
	rawModeNum := boxMode(m["PROXY_MODE"])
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
	iv6 := boxBool(firstNonEmpty(m["PROXY_IPV6"], m["ipv6"]))
	return &box4Info{variant, cfgFile, bn, pm, mtd, rawModeNum, tp, rp, td, iv6, m}
}
