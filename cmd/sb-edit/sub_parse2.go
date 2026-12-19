package main

import (
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
)

func parseVmessURI(b64Part string) map[string]any {
	b, err := decodeB64Loose(b64Part)
	if err != nil { return nil }
	var m map[string]any
	if json.Unmarshal(b, &m) != nil { return nil }
	str := func(k string) string {
		switch t := m[k].(type) {
		case string: return t
		case float64: return strconv.Itoa(int(t))
		}
		return ""
	}
	host := str("add"); port, _ := strconv.Atoi(str("port"))
	if host == "" || port <= 0 { return nil }
	aid, _ := strconv.Atoi(str("aid"))
	ob := map[string]any{
		"type": "vmess", "tag": firstNonEmpty(str("ps"), "vmess-"+host),
		"server": host, "server_port": port, "uuid": str("id"),
		"security": firstNonEmpty(str("scy"), "auto"), "alter_id": aid,
	}
	if strings.EqualFold(str("tls"), "tls") {
		tls := map[string]any{"enabled": true, "server_name": firstNonEmpty(str("sni"), str("host"), host)}
		if fp := str("fp"); fp != "" {
			tls["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
		}
		ob["tls"] = tls
	}
	switch strings.ToLower(str("net")) {
	case "ws":
		tr := map[string]any{"type": "ws", "path": firstNonEmpty(str("path"), "/")}
		if h := str("host"); h != "" { tr["headers"] = map[string]string{"Host": h} }
		ob["transport"] = tr
	case "grpc":
		ob["transport"] = map[string]any{"type": "grpc", "service_name": firstNonEmpty(str("path"), str("serviceName"))}
	case "httpupgrade":
		tr := map[string]any{"type": "httpupgrade", "path": firstNonEmpty(str("path"), "/")}
		if h := str("host"); h != "" { tr["headers"] = map[string]string{"Host": h} }
		ob["transport"] = tr
	}
	return ob
}

func parseSSURI(raw string) map[string]any {
	rest := strings.TrimSpace(raw[5:])
	tag := ""
	if i := strings.LastIndexByte(rest, '#'); i >= 0 {
		tag, _ = url.QueryUnescape(rest[i+1:])
		rest = rest[:i]
	}
	if i := strings.IndexByte(rest, '?'); i >= 0 { rest = rest[:i] }
	var method, pass, host string
	var port int
	if at := strings.LastIndexByte(rest, '@'); at >= 0 {
		ui, hp := rest[:at], rest[at+1:]
		if !strings.Contains(ui, ":") {
			if dec, err := decodeB64Loose(ui); err == nil { ui = string(dec) }
		}
		if c := strings.IndexByte(ui, ':'); c > 0 { method, pass = ui[:c], ui[c+1:] }
		if u, err := url.Parse("http://" + hp); err == nil { host = u.Hostname(); port, _ = strconv.Atoi(u.Port()) }
	} else if dec, err := decodeB64Loose(rest); err == nil {
		s := string(dec)
		if at := strings.LastIndexByte(s, '@'); at >= 0 {
			if c := strings.IndexByte(s[:at], ':'); c > 0 { method, pass = s[:c], s[c+1:at] }
			if u, err := url.Parse("http://" + s[at+1:]); err == nil { host = u.Hostname(); port, _ = strconv.Atoi(u.Port()) }
		}
	}
	if host == "" || port <= 0 || method == "" { return nil }
	if tag == "" { tag = "ss-" + host }
	return map[string]any{"type": "shadowsocks", "tag": tag, "server": host, "server_port": port, "method": method, "password": pass}
}

func parseXrayJSONOutbounds(obj map[string]any) []map[string]any {
	rawObs, ok := obj["outbounds"].([]any)
	if !ok {
		return nil
	}
	hasProto := false
	for _, it := range rawObs {
		if m, ok := it.(map[string]any); ok {
			if _, has := m["protocol"].(string); has {
				hasProto = true
				break
			}
		}
	}
	if !hasProto {
		return nil
	}
	var out []map[string]any
	for _, it := range rawObs {
		item, ok := it.(map[string]any)
		if !ok { continue }
		proto, _ := item["protocol"].(string)
		proto = strings.ToLower(proto)
		if proto == "" || proto == "freedom" || proto == "blackhole" || proto == "dns" || proto == "loopback" {
			continue
		}
		tag, _ := item["tag"].(string)
		if tag == "" { tag = proto }
		settings, _ := item["settings"].(map[string]any)
		st, _ := item["streamSettings"].(map[string]any)
		sec, _ := st["security"].(string)
		sec = strings.ToLower(sec)
		buildTLS := func(defHost string) map[string]any {
			if sec == "" || sec == "none" { return nil }
			var src map[string]any
			switch sec {
			case "reality":
				src, _ = st["realitySettings"].(map[string]any)
			case "xtls":
				src, _ = st["xtlsSettings"].(map[string]any)
			default:
				src, _ = st["tlsSettings"].(map[string]any)
			}
			sn, _ := src["serverName"].(string)
			insec, _ := src["allowInsecure"].(bool)
			t := map[string]any{"enabled": true, "server_name": firstNonEmpty(sn, defHost), "insecure": insec}
			if fp, _ := src["fingerprint"].(string); fp != "" {
				t["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
			}
			if sec == "reality" {
				pk, _ := src["publicKey"].(string)
				sid, _ := src["shortId"].(string)
				t["reality"] = map[string]any{"enabled": true, "public_key": pk, "short_id": sid}
			}
			return t
		}
		if proto == "vless" || proto == "vmess" {
			vnext, _ := settings["vnext"].([]any)
			if len(vnext) == 0 { continue }
			vn, _ := vnext[0].(map[string]any)
			addr, _ := vn["address"].(string)
			portF, _ := vn["port"].(float64)
			if addr == "" || int(portF) <= 0 { continue }
			users, _ := vn["users"].([]any)
			var usr map[string]any
			if len(users) > 0 { usr, _ = users[0].(map[string]any) }
			uid, _ := usr["id"].(string)
			ob := map[string]any{"type": proto, "tag": tag, "server": addr, "server_port": int(portF), "uuid": uid}
			if proto == "vless" {
				ob["packet_encoding"] = "xudp"
				if fl, _ := usr["flow"].(string); fl != "" && !strings.Contains(fl, "splice") {
					ob["flow"] = fl
				}
			} else {
				scy, _ := usr["security"].(string)
				aidF, _ := usr["alterId"].(float64)
				ob["security"] = firstNonEmpty(scy, "auto")
				ob["alter_id"] = int(aidF)
			}
			if tls := buildTLS(addr); tls != nil { ob["tls"] = tls }
			out = append(out, ob)
		} else if proto == "trojan" || proto == "shadowsocks" {
			srvs, _ := settings["servers"].([]any)
			if len(srvs) == 0 { continue }
			srv, _ := srvs[0].(map[string]any)
			addr, _ := srv["address"].(string)
			portF, _ := srv["port"].(float64)
			pw, _ := srv["password"].(string)
			if addr == "" || int(portF) <= 0 { continue }
			if proto == "trojan" {
				tls := buildTLS(addr)
				if tls == nil { tls = map[string]any{"enabled": true, "server_name": addr} }
				out = append(out, map[string]any{"type": "trojan", "tag": tag, "server": addr, "server_port": int(portF), "password": pw, "tls": tls})
			} else {
				mth, _ := srv["method"].(string)
				out = append(out, map[string]any{"type": "shadowsocks", "tag": tag, "server": addr, "server_port": int(portF), "method": firstNonEmpty(mth, "aes-256-gcm"), "password": pw})
			}
		}
	}
	return out
}
