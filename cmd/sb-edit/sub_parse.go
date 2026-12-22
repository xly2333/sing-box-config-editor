package main

import (
	"encoding/base64"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

var portSpecRe = regexp.MustCompile(`^\d+(:\d+)?$`)

func normalizePortSpecGo(spec string) []string {
	spec = strings.TrimSpace(spec)
	if spec == "" {
		return nil
	}
	var out []string
	for _, part := range strings.FieldsFunc(spec, func(r rune) bool { return r == ',' || r == ';' }) {
		p := strings.ReplaceAll(strings.TrimSpace(part), "-", ":")
		if portSpecRe.MatchString(p) {
			out = append(out, p)
		}
	}
	return out
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func safeFragmentUnescape(frag string) string {
	if frag == "" {
		return ""
	}
	if u, err := url.PathUnescape(frag); err == nil {
		return u
	}
	return frag
}

func fullUserPass(u *url.URL) string {
	if u.User == nil {
		return ""
	}
	user := u.User.Username()
	if pw, has := u.User.Password(); has {
		return user + ":" + pw
	}
	return user
}

func decodeB64Loose(s string) ([]byte, error) {
	s = strings.NewReplacer("\r", "", "\n", "", " ", "", "-", "+", "_", "/").Replace(strings.TrimSpace(s))
	if m := len(s) % 4; m != 0 {
		s += strings.Repeat("=", 4-m)
	}
	return base64.StdEncoding.DecodeString(s)
}

func parseShareURI(raw string) map[string]any {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.HasPrefix(raw, "#") {
		return nil
	}
	low := strings.ToLower(raw)
	if strings.HasPrefix(low, "vmess://") {
		return parseVmessURI(raw[8:])
	}
	if strings.HasPrefix(low, "ss://") {
		return parseSSURI(raw)
	}
	rawFrag := ""
	if hi := strings.LastIndexByte(raw, '#'); hi >= 0 {
		rawFrag = raw[hi+1:]
		raw = raw[:hi]
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" {
		return nil
	}
	proto := strings.ToLower(u.Scheme)
	tag := safeFragmentUnescape(rawFrag)
	if tag == "" {
		tag = proto + "-" + u.Hostname()
	}
	host := u.Hostname()
	port, _ := strconv.Atoi(u.Port())
	if port <= 0 {
		switch proto {
		case "ssh":
			port = 22
		case "http":
			port = 80
		case "socks", "socks5", "socks5h":
			port = 1080
		default:
			port = 443
		}
	}
	q := u.Query()
	user := ""
	if u.User != nil {
		user = u.User.Username()
	}
	authFull := fullUserPass(u)
	sni := firstNonEmpty(q.Get("sni"), q.Get("peer"), host)
	insec := q.Get("insecure") == "1" || q.Get("insecure") == "true" || q.Get("allowInsecure") == "1" || q.Get("allow_insecure") == "1"
	addTransport := func(ob map[string]any) {
		switch strings.ToLower(firstNonEmpty(q.Get("type"), q.Get("net"))) {
		case "ws":
			tr := map[string]any{"type": "ws", "path": firstNonEmpty(q.Get("path"), "/")}
			if h := firstNonEmpty(q.Get("host"), q.Get("wsHost")); h != "" {
				tr["headers"] = map[string]string{"Host": h}
			}
			ob["transport"] = tr
		case "httpupgrade", "xhttp", "splithttp":
			tr := map[string]any{"type": "httpupgrade", "path": firstNonEmpty(q.Get("path"), "/")}
			if h := q.Get("host"); h != "" {
				tr["headers"] = map[string]string{"Host": h}
			}
			ob["transport"] = tr
		case "grpc":
			ob["transport"] = map[string]any{"type": "grpc", "service_name": firstNonEmpty(q.Get("serviceName"), q.Get("service_name"), strings.TrimPrefix(q.Get("path"), "/"))}
		case "http", "h2":
			tr := map[string]any{"type": "http", "path": firstNonEmpty(q.Get("path"), "/")}
			if h := q.Get("host"); h != "" {
				tr["host"] = strings.Split(h, ",")
			}
			ob["transport"] = tr
		}
	}
	switch proto {
	case "hysteria2", "hy2":
		ob := map[string]any{
			"type": "hysteria2", "tag": tag, "server": host, "server_port": port, "password": firstNonEmpty(authFull, q.Get("auth")),
			"tls": map[string]any{"enabled": true, "server_name": sni, "alpn": []string{"h3"}, "insecure": insec},
		}
		if hop := normalizePortSpecGo(firstNonEmpty(q.Get("mport"), q.Get("ports"))); len(hop) > 0 {
			ob["server_ports"] = hop
		}
		if o := q.Get("obfs"); o != "" && o != "none" {
			ob["obfs"] = map[string]any{"type": o, "password": q.Get("obfs-password")}
		}
		return ob
	case "hysteria":
		up, _ := strconv.Atoi(q.Get("upmbps"))
		if up <= 0 {
			up = 50
		}
		down, _ := strconv.Atoi(q.Get("downmbps"))
		if down <= 0 {
			down = 200
		}
		return map[string]any{
			"type": "hysteria", "tag": tag, "server": host, "server_port": port,
			"auth_str": firstNonEmpty(q.Get("auth"), authFull), "up_mbps": up, "down_mbps": down,
			"tls": map[string]any{"enabled": true, "server_name": sni, "alpn": []string{"h3"}, "insecure": insec},
		}
	case "vless":
		sec := strings.ToLower(q.Get("security"))
		if sec == "" {
			if q.Get("pbk") != "" {
				sec = "reality"
			} else if port == 80 {
				sec = "none"
			} else {
				sec = "tls"
			}
		}
		tls := map[string]any{"enabled": sec != "none", "server_name": sni}
		if insec {
			tls["insecure"] = true
		}
		if fp := q.Get("fp"); fp != "" {
			tls["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
		}
		if sec == "reality" || q.Get("pbk") != "" {
			tls["enabled"] = true
			tls["reality"] = map[string]any{"enabled": true, "public_key": q.Get("pbk"), "short_id": q.Get("sid")}
			if _, hasUtls := tls["utls"]; !hasUtls {
				tls["utls"] = map[string]any{"enabled": true, "fingerprint": "chrome"}
			}
		}
		ob := map[string]any{"type": "vless", "tag": tag, "server": host, "server_port": port, "uuid": user, "packet_encoding": firstNonEmpty(q.Get("packetEncoding"), "xudp")}
		if tls["enabled"] == true {
			ob["tls"] = tls
		}
		if fl := q.Get("flow"); fl != "" {
			ob["flow"] = fl
		}
		addTransport(ob)
		return ob
	case "trojan":
		tls := map[string]any{"enabled": true, "server_name": sni, "insecure": insec}
		if fp := q.Get("fp"); fp != "" {
			tls["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
		}
		if q.Get("security") == "reality" || q.Get("pbk") != "" {
			tls["reality"] = map[string]any{"enabled": true, "public_key": q.Get("pbk"), "short_id": q.Get("sid")}
			if _, hasUtls := tls["utls"]; !hasUtls {
				tls["utls"] = map[string]any{"enabled": true, "fingerprint": "chrome"}
			}
		}
		ob := map[string]any{"type": "trojan", "tag": tag, "server": host, "server_port": port, "password": authFull, "tls": tls}
		addTransport(ob)
		return ob
	case "anytls":
		tls := map[string]any{"enabled": true, "server_name": sni, "insecure": insec}
		if fp := q.Get("fp"); fp != "" {
			tls["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
		}
		return map[string]any{"type": "anytls", "tag": tag, "server": host, "server_port": port, "password": authFull, "tls": tls}
	case "tuic":
		pass := ""
		if u.User != nil {
			pass, _ = u.User.Password()
		}
		alpn := []string{"h3"}
		if rawAlpn := strings.TrimSpace(q.Get("alpn")); rawAlpn != "" {
			var arr []string
			for _, a := range strings.Split(rawAlpn, ",") {
				if s := strings.TrimSpace(a); s != "" {
					arr = append(arr, s)
				}
			}
			if len(arr) > 0 {
				alpn = arr
			}
		}
		return map[string]any{
			"type": "tuic", "tag": tag, "server": host, "server_port": port, "uuid": user, "password": firstNonEmpty(pass, q.Get("password")),
			"congestion_control": firstNonEmpty(q.Get("congestion_control"), "bbr"),
			"udp_relay_mode":     firstNonEmpty(q.Get("udp_relay_mode"), "native"),
			"tls":                map[string]any{"enabled": true, "server_name": sni, "alpn": alpn, "insecure": insec},
		}
	case "wireguard", "wg":
		addrRaw := firstNonEmpty(q.Get("address"), q.Get("ip"), "10.0.0.2/32")
		var addrs []string
		for _, a := range strings.Split(addrRaw, ",") {
			s := strings.TrimSpace(a)
			if s == "" {
				continue
			}
			if !strings.Contains(s, "/") {
				if strings.Contains(s, ":") {
					s += "/128"
				} else {
					s += "/32"
				}
			}
			addrs = append(addrs, s)
		}
		mtu, _ := strconv.Atoi(q.Get("mtu"))
		if mtu <= 0 {
			mtu = 1408
		}
		return map[string]any{
			"type": "wireguard", "tag": tag, "server": host, "server_port": port,
			"local_address": addrs,
			"private_key":   firstNonEmpty(user, q.Get("privateKey"), q.Get("private_key")),
			"peer_public_key": firstNonEmpty(q.Get("publicKey"), q.Get("public_key")),
			"mtu": mtu,
		}
	case "socks", "socks5", "socks5h":
		ob := map[string]any{"type": "socks", "tag": tag, "server": host, "server_port": port, "version": "5"}
		if user != "" {
			ob["username"] = user
		}
		if u.User != nil {
			if pw, ok := u.User.Password(); ok && pw != "" {
				ob["password"] = pw
			}
		}
		return ob
	case "ssh":
		ob := map[string]any{"type": "ssh", "tag": tag, "server": host, "server_port": port, "user": firstNonEmpty(user, "root")}
		if u.User != nil {
			if pw, ok := u.User.Password(); ok && pw != "" {
				ob["password"] = pw
			}
		}
		return ob
	}
	return nil
}
