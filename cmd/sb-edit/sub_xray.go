package main

import (
	"strconv"
	"strings"
)

func xrayTLS(st map[string]any, addr string) map[string]any {
	sec := strings.ToLower(strField(st, "security"))
	if sec == "" || sec == "none" {
		return nil
	}
	src, _ := st[sec+"Settings"].(map[string]any)
	insecure, _ := src["allowInsecure"].(bool)
	t := map[string]any{"enabled": true, "server_name": firstNonEmpty(strField(src, "serverName"), addr), "insecure": insecure}
	setALPN(t, src["alpn"])
	fp := strField(src, "fingerprint")
	if sec == "reality" {
		t["reality"] = map[string]any{"enabled": true, "public_key": strField(src, "publicKey"), "short_id": strField(src, "shortId")}
		fp = firstNonEmpty(fp, "chrome")
	}
	if fp != "" {
		t["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
	}
	return t
}
func applyXrayStreamTransport(ob, st map[string]any) bool {
	net := strings.ToLower(strField(st, "network"))
	key := net + "Settings"
	if net == "h2" {
		key = "httpSettings"
	}
	m, _ := st[key].(map[string]any)
	headers, _ := m["headers"].(map[string]any)
	host := firstNonEmpty(strField(headers, "Host"), strField(headers, "host"), strings.Join(stringList(m["host"]), ","), strField(m, "wsHost"))
	early := strField(m, "maxEarlyData")
	if n, ok := m["maxEarlyData"].(float64); ok {
		early = strconv.Itoa(int(n))
	}
	return attachTransport(ob, net, strField(m, "path"), host, firstNonEmpty(strField(m, "serviceName"), strField(m, "service_name")), early, strField(m, "earlyDataHeaderName"))
}

func parseXrayJSONOutbounds(items []any, c *conversion) {
	for _, raw := range items {
		m, _ := raw.(map[string]any)
		proto := strings.ToLower(strField(m, "protocol"))
		settings, _ := m["settings"].(map[string]any)
		st, _ := m["streamSettings"].(map[string]any)
		key := "servers"
		switch proto {
		case "freedom", "blackhole", "dns", "loopback":
			continue
		case "vless", "vmess":
			key = "vnext"
		case "socks", "trojan", "shadowsocks":
		default:
			c.add(nil, "不支持的 Xray 协议")
			continue
		}
		servers, _ := settings[key].([]any)
		if len(servers) == 0 {
			c.add(nil, "Xray 缺少服务器")
			continue
		}
		for i, raw := range servers {
			server, _ := raw.(map[string]any)
			port := parsePort(server["port"])
			addr := strField(server, "address")
			if addr == "" || port == 0 {
				c.add(nil, "Xray 服务器或端口无效")
				continue
			}
			tag := firstNonEmpty(strField(m, "tag"), proto)
			if len(servers) > 1 {
				tag += "-" + strconv.Itoa(i+1)
			}
			ob := map[string]any{"type": proto, "tag": tag, "server": addr, "server_port": port}
			users, _ := server["users"].([]any)
			var u map[string]any
			if len(users) > 0 {
				u, _ = users[0].(map[string]any)
			}
			switch proto {
			case "vmess", "vless":
				ob["uuid"] = strField(u, "id")
				if proto == "vless" {
					ob["packet_encoding"] = "xudp"
					if flow := strField(u, "flow"); flow != "" && !strings.Contains(flow, "splice") {
						ob["flow"] = flow
					}
				} else {
					ob["security"] = firstNonEmpty(strField(u, "security"), "auto")
					aid, _ := u["alterId"].(float64)
					ob["alter_id"] = int(aid)
				}
			case "socks":
				ob["version"] = "5"
				if user := strField(u, "user"); user != "" {
					ob["username"] = user
					ob["password"] = strField(u, "pass")
				}
			case "trojan", "shadowsocks":
				ob["password"] = strField(server, "password")
				if proto == "shadowsocks" {
					ob["method"] = firstNonEmpty(strField(server, "method"), "aes-256-gcm")
				}
			}
			if t := xrayTLS(st, addr); t != nil {
				ob["tls"] = t
			} else if proto == "trojan" {
				ob["tls"] = map[string]any{"enabled": true, "server_name": addr}
			}
			if !applyXrayStreamTransport(ob, st) {
				c.add(nil, "不支持 XHTTP / SplitHTTP")
				continue
			}
			c.add(ob, "")
		}
	}
}
