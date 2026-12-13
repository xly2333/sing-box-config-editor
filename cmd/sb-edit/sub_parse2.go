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
		ob["tls"] = map[string]any{"enabled": true, "server_name": firstNonEmpty(str("sni"), str("host"), host)}
	}
	if str("net") == "ws" {
		tr := map[string]any{"type": "ws", "path": firstNonEmpty(str("path"), "/")}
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
