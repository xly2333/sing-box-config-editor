package main

import (
	"net/netip"
	"os"
	"path/filepath"
	"strings"
)

func recoveryEnv(wd string) []string {
	return []string{"SB_EDIT_DIR=" + filepath.Clean(wd), "SB_EDIT_TUN=" + tunPrefixes(wd)}
}

// An unavailable or malformed config never authorizes legacy cleanup.
func tunPrefixes(wd string) string {
	file := filepath.Join(wd, "config.json")
	if st, err := os.Lstat(file); err != nil || !st.Mode().IsRegular() {
		return ""
	}
	data, err := readLimited(file)
	var cfg map[string]any
	if err != nil || decodeJSONC(data, &cfg) != nil {
		return ""
	}
	inbounds, _ := cfg["inbounds"].([]any)
	var prefixes []string
	for _, raw := range inbounds {
		in, _ := raw.(map[string]any)
		if in["type"] != "tun" {
			continue
		}
		for _, key := range []string{"address", "inet4_address", "inet6_address"} {
			values, ok := in[key].([]any)
			if !ok {
				values = []any{in[key]}
			}
			for _, v := range values {
				s, _ := v.(string)
				p, err := netip.ParsePrefix(s)
				if err != nil || p.Bits() == 0 || p.Addr().Is4In6() ||
					(key == "inet4_address" && !p.Addr().Is4()) || (key == "inet6_address" && !p.Addr().Is6()) {
					continue
				}
				prefixes = append(prefixes, p.String())
				if len(prefixes) > 256 {
					return "" // Bound the environment block and PowerShell work.
				}
			}
		}
	}
	return strings.Join(prefixes, ",")
}
