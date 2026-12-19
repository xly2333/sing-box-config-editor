package main

import (
	"strconv"
	"strings"
)

func parseClashYAMLProxies(text string) []map[string]any {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	inP := false
	var items []map[string]string
	var cur map[string]string
	subSection := ""
	flush := func() {
		if len(cur) > 0 {
			items = append(items, cur)
			cur = nil
		}
		subSection = ""
	}
	for _, rl := range lines {
		t := strings.TrimSpace(rl)
		if t == "" || strings.HasPrefix(t, "#") {
			continue
		}
		indent := len(rl) - len(strings.TrimLeft(rl, " \t"))
		if indent == 0 && !strings.HasPrefix(t, "-") {
			if strings.HasPrefix(t, "proxies:") {
				inP = true
				continue
			}
			if inP {
				break
			}
		}
		if !inP {
			continue
		}
		if strings.HasPrefix(t, "- {") && strings.HasSuffix(t, "}") {
			flush()
			it := map[string]string{}
			for _, seg := range strings.Split(t[3:len(t)-1], ",") {
				if idx := strings.IndexByte(seg, ':'); idx > 0 {
					it[strings.TrimSpace(seg[:idx])] = strings.Trim(strings.TrimSpace(seg[idx+1:]), "\"'")
				}
			}
			if len(it) > 0 {
				items = append(items, it)
			}
			continue
		}
		if strings.HasPrefix(t, "- ") {
			flush()
			cur = map[string]string{}
			t = strings.TrimSpace(t[2:])
			indent = 2
		}
		if cur != nil {
			if idx := strings.IndexByte(t, ':'); idx > 0 {
				k := strings.TrimSpace(t[:idx])
				v := strings.Trim(strings.TrimSpace(t[idx+1:]), "\"'")
				if v == "" {
					if k == "ws-opts" || k == "grpc-opts" || k == "reality-opts" || k == "headers" {
						if k == "headers" && subSection == "ws-opts" {
							subSection = "ws-headers"
						} else {
							subSection = k
						}
					}
					continue
				}
				if indent <= 4 && subSection != "" && k != "path" && k != "Host" && k != "host" && k != "grpc-service-name" && k != "public-key" && k != "short-id" {
					subSection = ""
				}
				if subSection != "" {
					cur[subSection+"."+k] = v
				} else {
					cur[k] = v
				}
			}
		}
	}
	flush()
	var out []map[string]any
	for _, m := range items {
		if ob := clashMapToSingBox(m); ob != nil {
			out = append(out, ob)
		}
	}
	return out
}

func applyClashTransport(ob map[string]any, m map[string]string) {
	switch strings.ToLower(m["network"]) {
	case "ws":
		tr := map[string]any{"type": "ws", "path": firstNonEmpty(m["ws-opts.path"], m["ws-path"], "/")}
		if h := firstNonEmpty(m["ws-headers.Host"], m["ws-headers.host"], m["ws-opts.Host"], m["servername"]); h != "" {
			tr["headers"] = map[string]string{"Host": h}
		}
		ob["transport"] = tr
	case "grpc":
		ob["transport"] = map[string]any{"type": "grpc", "service_name": firstNonEmpty(m["grpc-opts.grpc-service-name"], m["grpc-service-name"])}
	case "httpupgrade":
		ob["transport"] = map[string]any{"type": "httpupgrade", "path": firstNonEmpty(m["ws-opts.path"], "/")}
	}
}

func clashMapToSingBox(m map[string]string) map[string]any {
	typ, name, srv := strings.ToLower(m["type"]), m["name"], m["server"]
	port, _ := strconv.Atoi(m["port"])
	if name == "" || srv == "" || port <= 0 {
		return nil
	}
	sni := firstNonEmpty(m["sni"], m["servername"], srv)
	ins := strings.EqualFold(m["skip-cert-verify"], "true")
	tlsObj := func(en bool, h3 bool) map[string]any {
		t := map[string]any{"enabled": en, "server_name": sni, "insecure": ins}
		if h3 {
			t["alpn"] = []string{"h3"}
		}
		if fp := m["client-fingerprint"]; fp != "" {
			t["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
		}
		if pk := m["reality-opts.public-key"]; pk != "" {
			t["enabled"] = true
			t["reality"] = map[string]any{"enabled": true, "public_key": pk, "short_id": m["reality-opts.short-id"]}
		}
		return t
	}
	switch typ {
	case "ss", "shadowsocks":
		return map[string]any{"type": "shadowsocks", "tag": name, "server": srv, "server_port": port, "method": m["cipher"], "password": m["password"]}
	case "trojan":
		ob := map[string]any{"type": "trojan", "tag": name, "server": srv, "server_port": port, "password": m["password"], "tls": tlsObj(true, false)}
		applyClashTransport(ob, m)
		return ob
	case "hysteria2", "hy2":
		ob := map[string]any{"type": "hysteria2", "tag": name, "server": srv, "server_port": port, "password": m["password"], "tls": tlsObj(true, true)}
		if m["obfs"] != "" {
			ob["obfs"] = map[string]any{"type": m["obfs"], "password": m["obfs-password"]}
		}
		return ob
	case "vless":
		tlsEn := strings.EqualFold(m["tls"], "true") || m["reality-opts.public-key"] != ""
		ob := map[string]any{"type": "vless", "tag": name, "server": srv, "server_port": port, "uuid": m["uuid"], "tls": tlsObj(tlsEn, false), "packet_encoding": "xudp"}
		if m["flow"] != "" {
			ob["flow"] = m["flow"]
		}
		applyClashTransport(ob, m)
		return ob
	case "vmess":
		aid, _ := strconv.Atoi(m["alterId"])
		ob := map[string]any{"type": "vmess", "tag": name, "server": srv, "server_port": port, "uuid": m["uuid"], "security": firstNonEmpty(m["cipher"], "auto"), "alter_id": aid}
		if strings.EqualFold(m["tls"], "true") {
			ob["tls"] = tlsObj(true, false)
		}
		applyClashTransport(ob, m)
		return ob
	case "anytls":
		return map[string]any{"type": "anytls", "tag": name, "server": srv, "server_port": port, "password": m["password"], "tls": tlsObj(true, false)}
	case "tuic":
		return map[string]any{"type": "tuic", "tag": name, "server": srv, "server_port": port, "uuid": m["uuid"], "password": m["password"], "tls": tlsObj(true, true)}
	}
	return nil
}
