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

func applyClashTransport(ob map[string]any, m map[string]string) {
	net := strings.ToLower(m["network"])
	path := firstNonEmpty(m[net+"-opts.path"], m["path"])
	host := firstNonEmpty(m[net+"-opts.host"], m["host"])
	switch net {
	case "ws", "httpupgrade":
		path = firstNonEmpty(path, m["ws-opts.path"], m["ws-path"])
		host = firstNonEmpty(m["ws-opts.headers.Host"], m["ws-opts.headers.host"], m["ws-headers.Host"], m["ws-headers.host"], m["ws-opts.Host"], host, m["wsHost"], m["servername"])
	case "h2", "http":
		host = firstNonEmpty(host, m["h2-opts.host"], m["http-opts.headers.Host"])
		path = firstNonEmpty(path, m["http-opts.path"])
	}
	service := firstNonEmpty(m["grpc-opts.grpc-service-name"], m["grpc-opts.serviceName"], m["grpc-service-name"], m["serviceName"])
	attachTransport(ob, net, path, host, service, m["ws-opts.max-early-data"], m["ws-opts.early-data-header-name"])
}

func clashMapToSingBox(m map[string]string) map[string]any {
	typ, name, srv := strings.ToLower(m["type"]), m["name"], m["server"]
	port := parsePort(m["port"])
	if name == "" || srv == "" || port <= 0 || unsupportedNetwork(m["network"]) {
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
			"up_mbps":  up, "down_mbps": down, "tls": tlsObj(true, true),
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
	case "socks", "socks5":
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
