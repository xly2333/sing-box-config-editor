package main

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

var proxyOutboundTypes = map[string]bool{
	"vless": true, "vmess": true, "trojan": true, "shadowsocks": true, "shadowsocksr": true,
	"hysteria": true, "hysteria2": true, "tuic": true, "anytls": true, "wireguard": true,
	"ssh": true, "socks": true, "http": true, "shadowtls": true, "tor": true, "naive": true,
}

func parseUserinfoHeader(h string) map[string]int64 {
	if strings.TrimSpace(h) == "" {
		return nil
	}
	res := map[string]int64{}
	for _, seg := range strings.Split(h, ";") {
		kv := strings.SplitN(strings.TrimSpace(seg), "=", 2)
		if len(kv) == 2 {
			if n, err := strconv.ParseInt(strings.TrimSpace(kv[1]), 10, 64); err == nil {
				res[strings.ToLower(strings.TrimSpace(kv[0]))] = n
			}
		}
	}
	if len(res) == 0 {
		return nil
	}
	return res
}

func dedupOutboundTags(obs []map[string]any) []map[string]any {
	used := map[string]bool{}
	for _, ob := range obs {
		base, _ := ob["tag"].(string)
		base = strings.TrimSpace(base)
		if base == "" {
			base = "node"
		}
		cand := base
		for n := 2; used[cand]; n++ {
			cand = fmt.Sprintf("%s #%d", base, n)
		}
		used[cand] = true
		ob["tag"] = cand
	}
	return obs
}

func filterProxyNodes(obs []map[string]any) []map[string]any {
	var out []map[string]any
	for _, o := range obs {
		t, _ := o["type"].(string)
		if proxyOutboundTypes[strings.ToLower(t)] {
			out = append(out, o)
		}
	}
	return out
}

func convertSubBody(rawText string) (string, []map[string]any) {
	tr := strings.TrimSpace(strings.TrimPrefix(rawText, "\uFEFF"))
	lines := strings.Split(strings.ReplaceAll(tr, "\r\n", "\n"), "\n")
	i := 0
	for i < len(lines) {
		lt := strings.TrimSpace(lines[i])
		if lt == "" || strings.HasPrefix(lt, "#") || strings.HasPrefix(lt, "//") {
			i++
			continue
		}
		break
	}
	nc := strings.TrimSpace(strings.Join(lines[i:], "\n"))
	if strings.HasPrefix(nc, "{") || strings.HasPrefix(nc, "[") {
		cleanJSON := stripJSONCComments(nc)
		if strings.HasPrefix(nc, "{") {
			var rawObj map[string]any
			if json.Unmarshal([]byte(cleanJSON), &rawObj) == nil {
				if srvs, ok := rawObj["servers"].([]any); ok && len(srvs) > 0 {
					var sip []map[string]any
					for _, it := range srvs {
						m, _ := it.(map[string]any)
						srv, _ := m["server"].(string)
						portF, _ := m["server_port"].(float64)
						mth, _ := m["method"].(string)
						pw, _ := m["password"].(string)
						rem, _ := m["remarks"].(string)
						if srv != "" && int(portF) > 0 && mth != "" {
							ob := map[string]any{"type": "shadowsocks", "tag": firstNonEmpty(rem, "ss-"+srv), "server": srv, "server_port": int(portF), "method": mth, "password": pw}
							if pl, _ := m["plugin"].(string); pl != "" {
								if pl == "simple-obfs" {
									pl = "obfs-local"
								}
								ob["plugin"] = pl
								if po, _ := m["plugin_opts"].(string); po != "" {
									ob["plugin_opts"] = po
								}
							}
							sip = append(sip, ob)
						}
					}
					if len(sip) > 0 {
						return "sip008-json", dedupOutboundTags(sip)
					}
				}
				if xr := parseXrayJSONOutbounds(rawObj); len(xr) > 0 {
					return "xray-json", dedupOutboundTags(xr)
				}
			}
			var obj struct {
				Outbounds []map[string]any `json:"outbounds"`
			}
			if json.Unmarshal([]byte(cleanJSON), &obj) == nil && len(obj.Outbounds) > 0 {
				nodes := filterProxyNodes(obj.Outbounds)
				if len(nodes) > 0 {
					return "sing-box-json", dedupOutboundTags(nodes)
				}
			}
		} else {
			var arr []map[string]any
			if json.Unmarshal([]byte(cleanJSON), &arr) == nil && len(arr) > 0 {
				nodes := filterProxyNodes(arr)
				if len(nodes) > 0 {
					return "sing-box-array", dedupOutboundTags(nodes)
				}
			}
		}
	}
	if strings.Contains(tr, "proxies:") {
		if obs := parseClashYAMLProxies(tr); len(obs) > 0 {
			return "clash-yaml", dedupOutboundTags(obs)
		}
	}
	parseL := func(s string) []map[string]any {
		var obs []map[string]any
		for _, l := range strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n") {
			if ob := parseShareURI(l); ob != nil {
				obs = append(obs, ob)
			}
		}
		return obs
	}
	if obs := parseL(tr); len(obs) > 0 {
		return "share-links", dedupOutboundTags(obs)
	}
	if dec, err := decodeB64Loose(tr); err == nil {
		decStr := strings.TrimPrefix(string(dec), "\uFEFF")
		if strings.Contains(decStr, "proxies:") {
			if obs := parseClashYAMLProxies(decStr); len(obs) > 0 {
				return "base64-clash-yaml", dedupOutboundTags(obs)
			}
		}
		if obs := parseL(decStr); len(obs) > 0 {
			return "base64-links", dedupOutboundTags(obs)
		}
	}
	return "unknown", nil
}
