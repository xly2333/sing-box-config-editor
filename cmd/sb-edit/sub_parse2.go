package main

import (
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
)

func parseVmessURI(b64Part string) map[string]any {
	b, err := decodeB64Loose(b64Part)
	if err != nil {
		return nil
	}
	var m map[string]any
	if json.Unmarshal(b, &m) != nil {
		return nil
	}
	str := func(k string) string {
		switch t := m[k].(type) {
		case string:
			return t
		case float64:
			return strconv.Itoa(int(t))
		case bool:
			if t {
				return "true"
			}
			return "false"
		}
		return ""
	}
	host := str("add")
	port, _ := strconv.Atoi(str("port"))
	if host == "" || port <= 0 {
		return nil
	}
	aid, _ := strconv.Atoi(str("aid"))
	ob := map[string]any{
		"type": "vmess", "tag": firstNonEmpty(str("ps"), "vmess-"+host),
		"server": host, "server_port": port, "uuid": str("id"),
		"security": firstNonEmpty(str("scy"), "auto"), "alter_id": aid,
	}
	tlsFlag := strings.ToLower(str("tls"))
	if tlsFlag == "tls" || tlsFlag == "true" || tlsFlag == "1" {
		tls := map[string]any{"enabled": true, "server_name": firstNonEmpty(str("sni"), str("host"), host)}
		if fp := str("fp"); fp != "" {
			tls["utls"] = map[string]any{"enabled": true, "fingerprint": fp}
		}
		if strings.EqualFold(str("allowInsecure"), "true") || str("allowInsecure") == "1" || strings.EqualFold(str("insecure"), "true") || str("insecure") == "1" {
			tls["insecure"] = true
		}
		ob["tls"] = tls
	}
	switch strings.ToLower(str("net")) {
	case "ws":
		tr := map[string]any{"type": "ws", "path": firstNonEmpty(str("path"), "/")}
		if h := str("host"); h != "" {
			tr["headers"] = map[string]string{"Host": h}
		}
		ob["transport"] = tr
	case "grpc":
		ob["transport"] = map[string]any{"type": "grpc", "service_name": firstNonEmpty(str("path"), str("serviceName"))}
	case "httpupgrade":
		tr := map[string]any{"type": "httpupgrade", "path": firstNonEmpty(str("path"), "/")}
		if h := str("host"); h != "" {
			tr["headers"] = map[string]string{"Host": h}
		}
		ob["transport"] = tr
	}
	return ob
}

func parseSSURI(raw string) map[string]any {
	rest := strings.TrimSpace(raw[5:])
	tag := ""
	if i := strings.LastIndexByte(rest, '#'); i >= 0 {
		tag = safeFragmentUnescape(rest[i+1:])
		rest = rest[:i]
	}
	var pluginRaw string
	if i := strings.IndexByte(rest, '?'); i >= 0 {
		if qv, err := url.ParseQuery(rest[i+1:]); err == nil {
			pluginRaw = qv.Get("plugin")
		}
		rest = rest[:i]
	}
	var method, pass, host string
	var port int
	if at := strings.LastIndexByte(rest, '@'); at >= 0 {
		ui, hp := rest[:at], rest[at+1:]
		if unesc, err := url.PathUnescape(ui); err == nil && strings.Contains(unesc, ":") {
			ui = unesc
		} else if !strings.Contains(ui, ":") {
			if dec, err := decodeB64Loose(ui); err == nil {
				ui = string(dec)
			}
		}
		if c := strings.IndexByte(ui, ':'); c > 0 {
			method, pass = ui[:c], ui[c+1:]
		}
		if u, err := url.Parse("ss://" + hp); err == nil {
			host = u.Hostname()
			port, _ = strconv.Atoi(u.Port())
		}
	} else if dec, err := decodeB64Loose(rest); err == nil {
		s := string(dec)
		if at := strings.LastIndexByte(s, '@'); at >= 0 {
			if c := strings.IndexByte(s[:at], ':'); c > 0 {
				method, pass = s[:c], s[c+1:at]
			}
			if u, err := url.Parse("ss://" + s[at+1:]); err == nil {
				host = u.Hostname()
				port, _ = strconv.Atoi(u.Port())
			}
		}
	}
	if host == "" || port <= 0 || method == "" {
		return nil
	}
	if tag == "" {
		tag = "ss-" + host
	}
	ob := map[string]any{"type": "shadowsocks", "tag": tag, "server": host, "server_port": port, "method": method, "password": pass}
	if pluginRaw != "" {
		parts := strings.SplitN(pluginRaw, ";", 2)
		pl := strings.TrimSpace(parts[0])
		if pl == "simple-obfs" {
			pl = "obfs-local"
		}
		if pl != "" {
			ob["plugin"] = pl
			if len(parts) == 2 && strings.TrimSpace(parts[1]) != "" {
				ob["plugin_opts"] = strings.TrimSpace(parts[1])
			}
		}
	}
	return ob
}

func applyXrayStreamTransport(ob map[string]any, st map[string]any) {
	if st == nil {
		return
	}
	netType, _ := st["network"].(string)
	switch strings.ToLower(netType) {
	case "ws":
		ws, _ := st["wsSettings"].(map[string]any)
		p, _ := ws["path"].(string)
		tr := map[string]any{"type": "ws", "path": firstNonEmpty(p, "/")}
		if hdrs, ok := ws["headers"].(map[string]any); ok {
			if h, _ := hdrs["Host"].(string); h != "" {
				tr["headers"] = map[string]string{"Host": h}
			}
		} else if h, _ := ws["host"].(string); h != "" {
			tr["headers"] = map[string]string{"Host": h}
		}
		ob["transport"] = tr
	case "grpc":
		gs, _ := st["grpcSettings"].(map[string]any)
		sn, _ := gs["serviceName"].(string)
		ob["transport"] = map[string]any{"type": "grpc", "service_name": sn}
	case "httpupgrade", "xhttp", "splithttp":
		hs, _ := st["httpupgradeSettings"].(map[string]any)
		if hs == nil {
			hs, _ = st["xhttpSettings"].(map[string]any)
		}
		p, _ := hs["path"].(string)
		tr := map[string]any{"type": "httpupgrade", "path": firstNonEmpty(p, "/")}
		if h, _ := hs["host"].(string); h != "" {
			tr["headers"] = map[string]string{"Host": h}
		}
		ob["transport"] = tr
	case "h2", "http":
		hs, _ := st["httpSettings"].(map[string]any)
		p, _ := hs["path"].(string)
		tr := map[string]any{"type": "http", "path": firstNonEmpty(p, "/")}
		if hosts, ok := hs["host"].([]any); ok && len(hosts) > 0 {
			var arr []string
			for _, x := range hosts {
				if s, ok := x.(string); ok && s != "" {
					arr = append(arr, s)
				}
			}
			if len(arr) > 0 {
				tr["host"] = arr
			}
		}
		ob["transport"] = tr
	}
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
		if !ok {
			continue
		}
		proto, _ := item["protocol"].(string)
		proto = strings.ToLower(proto)
		if proto == "" || proto == "freedom" || proto == "blackhole" || proto == "dns" || proto == "loopback" {
			continue
		}
		tag, _ := item["tag"].(string)
		if tag == "" {
			tag = proto
		}
		settings, _ := item["settings"].(map[string]any)
		st, _ := item["streamSettings"].(map[string]any)
		sec, _ := st["security"].(string)
		sec = strings.ToLower(sec)
		buildTLS := func(defHost string) map[string]any {
			if sec == "" || sec == "none" {
				return nil
			}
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
				if _, hasUtls := t["utls"]; !hasUtls {
					t["utls"] = map[string]any{"enabled": true, "fingerprint": "chrome"}
				}
			}
			return t
		}
		if proto == "vless" || proto == "vmess" {
			vnext, _ := settings["vnext"].([]any)
			for _, rawVn := range vnext {
				vn, ok := rawVn.(map[string]any)
				if !ok {
					continue
				}
				addr, _ := vn["address"].(string)
				portF, _ := vn["port"].(float64)
				if addr == "" || int(portF) <= 0 {
					continue
				}
				users, _ := vn["users"].([]any)
				var usr map[string]any
				if len(users) > 0 {
					usr, _ = users[0].(map[string]any)
				}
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
				if tls := buildTLS(addr); tls != nil {
					ob["tls"] = tls
				}
				applyXrayStreamTransport(ob, st)
				out = append(out, ob)
			}
		} else if proto == "trojan" || proto == "shadowsocks" {
			srvs, _ := settings["servers"].([]any)
			for _, rawSrv := range srvs {
				srv, ok := rawSrv.(map[string]any)
				if !ok {
					continue
				}
				addr, _ := srv["address"].(string)
				portF, _ := srv["port"].(float64)
				pw, _ := srv["password"].(string)
				if addr == "" || int(portF) <= 0 {
					continue
				}
				if proto == "trojan" {
					tls := buildTLS(addr)
					if tls == nil {
						tls = map[string]any{"enabled": true, "server_name": addr}
					}
					ob := map[string]any{"type": "trojan", "tag": tag, "server": addr, "server_port": int(portF), "password": pw, "tls": tls}
					applyXrayStreamTransport(ob, st)
					out = append(out, ob)
				} else {
					mth, _ := srv["method"].(string)
					out = append(out, map[string]any{"type": "shadowsocks", "tag": tag, "server": addr, "server_port": int(portF), "method": firstNonEmpty(mth, "aes-256-gcm"), "password": pw})
				}
			}
		}
	}
	return out
}
