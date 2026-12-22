package main

import (
	"regexp"
	"strconv"
	"strings"
)

var leadingIntRe = regexp.MustCompile(`\d+`)

func parseLeadingInt(s string) int {
	if m := leadingIntRe.FindString(strings.TrimSpace(s)); m != "" {
		n, _ := strconv.Atoi(m)
		return n
	}
	return 0
}

func stripYAMLInlineComment(s string) string {
	s = strings.TrimSpace(s)
	if len(s) == 0 {
		return ""
	}
	var quote byte
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if quote != 0 {
			if ch == quote && (i == 0 || s[i-1] != '\\') {
				quote = 0
			}
			continue
		}
		if ch == '"' || ch == '\'' {
			quote = ch
		} else if ch == '#' && (i == 0 || s[i-1] == ' ' || s[i-1] == '\t') {
			return strings.TrimSpace(s[:i])
		}
	}
	return s
}

func splitInlineYAMLMapInto(body, prefix string, out map[string]string) {
	depth := 0
	var quote byte
	start := 0
	push := func(seg string) {
		idx := strings.IndexByte(seg, ':')
		if idx <= 0 {
			return
		}
		k := strings.TrimSpace(seg[:idx])
		rawV := strings.TrimSpace(seg[idx+1:])
		if k == "" {
			return
		}
		if strings.HasPrefix(rawV, "{") && strings.HasSuffix(rawV, "}") {
			nextPrefix := k
			if prefix == "ws-opts" && k == "headers" {
				nextPrefix = "ws-headers"
			} else if prefix != "" {
				nextPrefix = prefix + "." + k
			}
			splitInlineYAMLMapInto(rawV[1:len(rawV)-1], nextPrefix, out)
			return
		}
		v := strings.Trim(rawV, "\"'")
		fullKey := k
		if prefix != "" {
			fullKey = prefix + "." + k
		}
		out[fullKey] = v
	}
	for i := 0; i < len(body); i++ {
		ch := body[i]
		if quote != 0 {
			if ch == quote && (i == 0 || body[i-1] != '\\') {
				quote = 0
			}
			continue
		}
		if ch == '"' || ch == '\'' {
			quote = ch
		} else if ch == '{' || ch == '[' {
			depth++
		} else if ch == '}' || ch == ']' {
			if depth > 0 {
				depth--
			}
		} else if ch == ',' && depth == 0 {
			push(body[start:i])
			start = i + 1
		}
	}
	push(body[start:])
}

func splitInlineYAMLMap(body string) map[string]string {
	out := map[string]string{}
	splitInlineYAMLMapInto(body, "", out)
	return out
}

func parseClashYAMLProxies(text string) []map[string]any {
	lines := strings.Split(strings.ReplaceAll(strings.TrimPrefix(text, "\uFEFF"), "\r\n", "\n"), "\n")
	inP := false
	var items []map[string]string
	var cur map[string]string
	itemIndent := -1
	subSection := ""
	subIndent := -1
	listKey := ""
	listIndent := -1

	flush := func() {
		if len(cur) > 0 {
			items = append(items, cur)
			cur = nil
		}
		subSection = ""
		subIndent = -1
		listKey = ""
		listIndent = -1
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
		// Nested block sequence item inside an active proxy (e.g. alpn:\n  - h3)
		if cur != nil && listKey != "" && strings.HasPrefix(t, "- ") && indent > itemIndent && indent >= listIndent {
			itemVal := strings.Trim(stripYAMLInlineComment(t[2:]), "\"'")
			if itemVal != "" {
				if cur[listKey] != "" {
					cur[listKey] += "," + itemVal
				} else {
					cur[listKey] = itemVal
				}
			}
			continue
		}
		if strings.HasPrefix(t, "- {") && strings.HasSuffix(stripYAMLInlineComment(t), "}") {
			cleanT := stripYAMLInlineComment(t)
			flush()
			it := splitInlineYAMLMap(cleanT[3 : len(cleanT)-1])
			if len(it) > 0 {
				items = append(items, it)
			}
			continue
		}
		if strings.HasPrefix(t, "- ") && (itemIndent < 0 || indent <= itemIndent) {
			flush()
			itemIndent = indent
			cur = map[string]string{}
			t = strings.TrimSpace(t[2:])
			indent = itemIndent + 2
		}
		if cur == nil {
			continue
		}
		if listKey != "" && indent <= listIndent {
			listKey = ""
			listIndent = -1
		}
		if subSection != "" && indent <= subIndent {
			subSection = ""
			subIndent = -1
		}
		if idx := strings.IndexByte(t, ':'); idx > 0 {
			k := strings.TrimSpace(t[:idx])
			rawV := stripYAMLInlineComment(t[idx+1:])
			if strings.HasPrefix(rawV, "{") && strings.HasSuffix(rawV, "}") {
				prefix := k
				if k == "headers" && subSection == "ws-opts" {
					prefix = "ws-headers"
				} else if subSection != "" {
					prefix = subSection + "." + k
				}
				splitInlineYAMLMapInto(rawV[1:len(rawV)-1], prefix, cur)
				continue
			}
			v := strings.Trim(rawV, "\"'")
			if v == "" {
				switch k {
				case "ws-opts", "grpc-opts", "reality-opts", "httpupgrade-opts", "h2-opts", "http-opts", "plugin-opts", "headers":
					if k == "headers" && subSection == "ws-opts" {
						subSection = "ws-headers"
					} else {
						subSection = k
					}
					subIndent = indent
				default:
					if subSection != "" {
						listKey = subSection + "." + k
					} else {
						listKey = k
					}
					listIndent = indent
				}
				continue
			}
			if subSection != "" {
				cur[subSection+"."+k] = v
			} else {
				cur[k] = v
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
		if ed, err := strconv.Atoi(m["ws-opts.max-early-data"]); err == nil && ed > 0 {
			tr["max_early_data"] = ed
			tr["early_data_header_name"] = firstNonEmpty(m["ws-opts.early-data-header-name"], "Sec-WebSocket-Protocol")
		}
		ob["transport"] = tr
	case "grpc":
		ob["transport"] = map[string]any{"type": "grpc", "service_name": firstNonEmpty(m["grpc-opts.grpc-service-name"], m["grpc-service-name"])}
	case "httpupgrade":
		tr := map[string]any{"type": "httpupgrade", "path": firstNonEmpty(m["httpupgrade-opts.path"], m["ws-opts.path"], "/")}
		if h := firstNonEmpty(m["httpupgrade-opts.host"], m["ws-headers.Host"]); h != "" {
			tr["headers"] = map[string]string{"Host": h}
		}
		ob["transport"] = tr
	case "h2", "http":
		tr := map[string]any{"type": "http", "path": firstNonEmpty(m["h2-opts.path"], m["http-opts.path"], "/")}
		if h := strings.Trim(m["h2-opts.host"], "[]"); h != "" {
			var hosts []string
			for _, p := range strings.Split(h, ",") {
				if s := strings.Trim(strings.TrimSpace(p), "\"'"); s != "" {
					hosts = append(hosts, s)
				}
			}
			if len(hosts) > 0 {
				tr["host"] = hosts
			}
		}
		ob["transport"] = tr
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
		if rawAlpn := strings.Trim(m["alpn"], "[]"); rawAlpn != "" {
			var arr []string
			for _, a := range strings.Split(rawAlpn, ",") {
				if s := strings.Trim(strings.TrimSpace(a), "\"'"); s != "" {
					arr = append(arr, s)
				}
			}
			if len(arr) > 0 {
				t["alpn"] = arr
			}
		} else if h3 {
			t["alpn"] = []string{"h3"}
		}
		if fp := m["client-fingerprint"]; fp != "" {
			t["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
		}
		if pk := m["reality-opts.public-key"]; pk != "" {
			t["enabled"] = true
			t["reality"] = map[string]any{"enabled": true, "public_key": pk, "short_id": m["reality-opts.short-id"]}
			if _, hasUtls := t["utls"]; !hasUtls {
				t["utls"] = map[string]any{"enabled": true, "fingerprint": "chrome"}
			}
		}
		return t
	}
	switch typ {
	case "ss", "shadowsocks":
		ob := map[string]any{"type": "shadowsocks", "tag": name, "server": srv, "server_port": port, "method": firstNonEmpty(m["cipher"], "aes-256-gcm"), "password": m["password"]}
		if m["plugin"] == "obfs" {
			ob["plugin"] = "obfs-local"
			ob["plugin_opts"] = "obfs=" + firstNonEmpty(m["plugin-opts.mode"], "tls") + ";obfs-host=" + firstNonEmpty(m["plugin-opts.host"], "www.bing.com")
		}
		return ob
	case "trojan":
		ob := map[string]any{"type": "trojan", "tag": name, "server": srv, "server_port": port, "password": m["password"], "tls": tlsObj(true, false)}
		applyClashTransport(ob, m)
		return ob
	case "hysteria2", "hy2":
		ob := map[string]any{"type": "hysteria2", "tag": name, "server": srv, "server_port": port, "password": m["password"], "tls": tlsObj(true, true)}
		if m["obfs"] != "" && m["obfs"] != "none" {
			ob["obfs"] = map[string]any{"type": m["obfs"], "password": m["obfs-password"]}
		}
		if hop := normalizePortSpecGo(firstNonEmpty(m["ports"], m["mport"])); len(hop) > 0 {
			ob["server_ports"] = hop
		}
		return ob
	case "hysteria":
		up := parseLeadingInt(m["up"])
		if up <= 0 {
			up = 50
		}
		down := parseLeadingInt(m["down"])
		if down <= 0 {
			down = 200
		}
		return map[string]any{
			"type": "hysteria", "tag": name, "server": srv, "server_port": port,
			"auth_str": firstNonEmpty(m["auth-str"], m["auth_str"]),
			"up_mbps": up, "down_mbps": down, "tls": tlsObj(true, true),
		}
	case "vless":
		tlsEn := strings.EqualFold(m["tls"], "true") || m["reality-opts.public-key"] != ""
		ob := map[string]any{"type": "vless", "tag": name, "server": srv, "server_port": port, "uuid": m["uuid"], "packet_encoding": "xudp"}
		if tlsEn {
			ob["tls"] = tlsObj(true, false)
		}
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
		return map[string]any{
			"type": "tuic", "tag": name, "server": srv, "server_port": port, "uuid": m["uuid"], "password": m["password"],
			"congestion_control": firstNonEmpty(m["congestion-controller"], "bbr"),
			"udp_relay_mode":     firstNonEmpty(m["udp-relay-mode"], "native"),
			"tls":                tlsObj(true, true),
		}
	case "socks5":
		ob := map[string]any{"type": "socks", "tag": name, "server": srv, "server_port": port, "version": "5"}
		if m["username"] != "" {
			ob["username"] = m["username"]
		}
		if m["password"] != "" {
			ob["password"] = m["password"]
		}
		return ob
	case "http":
		ob := map[string]any{"type": "http", "tag": name, "server": srv, "server_port": port}
		if m["username"] != "" {
			ob["username"] = m["username"]
		}
		if m["password"] != "" {
			ob["password"] = m["password"]
		}
		if strings.EqualFold(m["tls"], "true") {
			ob["tls"] = tlsObj(true, false)
		}
		return ob
	case "wireguard":
		ip := firstNonEmpty(m["ip"], "10.0.0.2/32")
		if !strings.Contains(ip, "/") {
			ip += "/32"
		}
		addrs := []string{ip}
		if v6 := m["ipv6"]; v6 != "" {
			if !strings.Contains(v6, "/") {
				v6 += "/128"
			}
			addrs = append(addrs, v6)
		}
		mtu, _ := strconv.Atoi(m["mtu"])
		if mtu <= 0 {
			mtu = 1408
		}
		return map[string]any{
			"type": "wireguard", "tag": name, "server": srv, "server_port": port,
			"local_address": addrs, "private_key": m["private-key"], "peer_public_key": m["public-key"], "mtu": mtu,
		}
	case "ssh":
		return map[string]any{"type": "ssh", "tag": name, "server": srv, "server_port": port, "user": firstNonEmpty(m["username"], "root"), "password": m["password"]}
	}
	return nil
}
