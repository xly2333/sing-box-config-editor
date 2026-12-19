package main

import (
	"encoding/base64"
	"net/url"
	"strconv"
	"strings"
)

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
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
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" {
		return nil
	}
	proto := strings.ToLower(u.Scheme)
	tag, _ := url.QueryUnescape(u.Fragment)
	if tag == "" {
		tag = proto + "-" + u.Hostname()
	}
	host := u.Hostname()
	port, _ := strconv.Atoi(u.Port())
	if port <= 0 {
		port = 443
	}
	q := u.Query()
	user := ""
	if u.User != nil {
		user = u.User.Username()
	}
	sni := firstNonEmpty(q.Get("sni"), q.Get("peer"), host)
	insec := q.Get("insecure") == "1" || q.Get("insecure") == "true" || q.Get("allowInsecure") == "1"
	addTransport := func(ob map[string]any) {
		switch strings.ToLower(q.Get("type")) {
		case "ws", "httpupgrade":
			tr := map[string]any{"type": strings.ToLower(q.Get("type")), "path": firstNonEmpty(q.Get("path"), "/")}
			if h := q.Get("host"); h != "" {
				tr["headers"] = map[string]string{"Host": h}
			}
			ob["transport"] = tr
		case "grpc":
			ob["transport"] = map[string]any{"type": "grpc", "service_name": firstNonEmpty(q.Get("serviceName"), q.Get("service_name"))}
		}
	}
	switch proto {
	case "hysteria2", "hy2":
		ob := map[string]any{
			"type": "hysteria2", "tag": tag, "server": host, "server_port": port, "password": user,
			"tls": map[string]any{"enabled": true, "server_name": sni, "alpn": []string{"h3"}, "insecure": insec},
		}
		if o := q.Get("obfs"); o != "" {
			ob["obfs"] = map[string]any{"type": o, "password": q.Get("obfs-password")}
		}
		return ob
	case "vless":
		tls := map[string]any{"enabled": q.Get("security") != "none", "server_name": sni}
		if insec {
			tls["insecure"] = true
		}
		if fp := q.Get("fp"); fp != "" {
			tls["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
		}
		if q.Get("security") == "reality" || q.Get("pbk") != "" {
			tls["reality"] = map[string]any{"enabled": true, "public_key": q.Get("pbk"), "short_id": q.Get("sid")}
		}
		ob := map[string]any{"type": "vless", "tag": tag, "server": host, "server_port": port, "uuid": user, "tls": tls, "packet_encoding": "xudp"}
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
		ob := map[string]any{"type": "trojan", "tag": tag, "server": host, "server_port": port, "password": user, "tls": tls}
		addTransport(ob)
		return ob
	case "anytls":
		tls := map[string]any{"enabled": true, "server_name": sni, "insecure": insec}
		if fp := q.Get("fp"); fp != "" {
			tls["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
		}
		return map[string]any{"type": "anytls", "tag": tag, "server": host, "server_port": port, "password": user, "tls": tls}
	case "tuic":
		pass := ""
		if u.User != nil {
			pass, _ = u.User.Password()
		}
		return map[string]any{
			"type": "tuic", "tag": tag, "server": host, "server_port": port, "uuid": user, "password": pass,
			"congestion_control": firstNonEmpty(q.Get("congestion_control"), "bbr"),
			"tls":                map[string]any{"enabled": true, "server_name": sni, "alpn": []string{"h3"}, "insecure": insec},
		}
	}
	return nil
}
