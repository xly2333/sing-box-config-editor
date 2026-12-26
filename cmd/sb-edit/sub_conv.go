package main

import (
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
	next := map[string]int{}
	for _, ob := range obs {
		tag, _ := ob["tag"].(string)
		typ, _ := ob["type"].(string)
		base := firstNonEmpty(strings.TrimSpace(tag), typ, "node")
		name := base
		for n := max(2, next[base]); used[name]; n++ {
			name = fmt.Sprintf("%s #%d", base, n)
			next[base] = n + 1
		}
		used[name] = true
		ob["tag"] = name
	}
	return obs
}

type conversion struct {
	format, reason string
	nodes          []map[string]any
	failed         int
}

func (c *conversion) add(node map[string]any, reason string) {
	if node != nil {
		c.nodes = append(c.nodes, node)
		return
	}
	c.failed++
	if c.reason == "" {
		c.reason = fmt.Sprintf("第 %d 项转换失败，%s，未覆盖原快照", len(c.nodes)+c.failed, reason)
	}
}

func convertSubBody(raw string) (string, []map[string]any) {
	c := convertSubscription(raw, true)
	if c.failed > 0 {
		return c.format, nil
	}
	return c.format, c.nodes
}

func stripSubHeader(s string) string {
	s = strings.TrimSpace(strings.TrimPrefix(s, "\uFEFF"))
	for len(s) > 0 {
		line, rest, _ := strings.Cut(s, "\n")
		low := strings.ToLower(line)
		if !strings.HasPrefix(line, "#") && !strings.HasPrefix(line, "//") && !strings.HasPrefix(low, "subscription-userinfo:") && !strings.HasPrefix(low, "profile-title:") && !strings.HasPrefix(low, "profile-update-interval:") {
			break
		}
		s = strings.TrimSpace(rest)
	}
	return s
}

func convertSubscription(raw string, decode bool) (c conversion) {
	text := stripSubHeader(raw)
	c.format = "unknown"
	defer func() { c.nodes = dedupOutboundTags(c.nodes) }()
	if strings.HasPrefix(text, "{") || strings.HasPrefix(text, "[") || strings.HasPrefix(text, "/*") {
		var obj any
		if err := decodeJSONC([]byte(text), &obj); err != nil {
			c.add(nil, "JSONC 格式无效")
			return
		}
		doc, _ := obj.(map[string]any)
		if servers, ok := doc["servers"].([]any); ok {
			c.format = "sip008-json"
			for _, raw := range servers {
				m, _ := raw.(map[string]any)
				srv, method := strField(m, "server"), strField(m, "method")
				port := parsePort(m["server_port"])
				if srv == "" || method == "" || port == 0 {
					c.add(nil, "SIP008 地址、端口或加密方式无效")
					continue
				}
				node := map[string]any{"type": "shadowsocks", "tag": firstNonEmpty(strField(m, "remarks"), "ss-"+srv), "server": srv, "server_port": port, "method": method, "password": strField(m, "password")}
				if p := strField(m, "plugin"); p != "" {
					if p == "simple-obfs" {
						p = "obfs-local"
					}
					node["plugin"] = p
					if opts := strField(m, "plugin_opts"); opts != "" {
						node["plugin_opts"] = opts
					}
				}
				c.add(node, "")
			}
			return
		}
		items, ok := obj.([]any)
		if !ok {
			items, _ = doc["outbounds"].([]any)
		}
		for _, raw := range items {
			m, _ := raw.(map[string]any)
			if strField(m, "protocol") != "" {
				c.format = "xray-json"
				parseXrayJSONOutbounds(items, &c)
				return
			}
		}
		c.format = "sing-box-json"
		for _, raw := range items {
			m, _ := raw.(map[string]any)
			typ := strings.ToLower(strField(m, "type"))
			switch typ {
			case "selector", "urltest", "direct", "block", "dns":
				continue
			}
			if !proxyOutboundTypes[typ] {
				c.add(nil, "不支持的出站类型")
				continue
			}
			if v, ok := m["server_port"]; ok {
				port := parsePort(v)
				if port == 0 {
					c.add(nil, "出站端口无效")
					continue
				}
				m["server_port"] = port
			}
			c.add(m, "")
		}
		return
	}
	if clashHeader.MatchString(text) {
		c.format = "clash-yaml"
		parseClashYAMLProxies(text, &c)
		return
	}
	if strings.Contains(text, "://") {
		c.format = "share-links"
		for _, line := range strings.Split(text, "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "//") {
				continue
			}
			c.add(parseShareURI(line), "链接无效或传输不受支持（含 XHTTP / SplitHTTP）")
		}
		return
	}
	if decode {
		if data, err := decodeB64Loose(text); err == nil && len(data) > 0 {
			inner := convertSubscription(string(data), false)
			if inner.format != "unknown" {
				if inner.format == "share-links" {
					inner.format = "links"
				}
				inner.format = "base64-" + inner.format
			}
			return inner
		}
	}
	return
}
