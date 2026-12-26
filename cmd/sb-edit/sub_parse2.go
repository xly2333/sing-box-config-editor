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
	port := parsePort(m["port"])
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
		setALPN(tls, m["alpn"])
		ob["tls"] = tls
	}
	if !attachTransport(ob, str("net"), str("path"), firstNonEmpty(str("host"), str("wsHost")), firstNonEmpty(str("serviceName"), str("service_name")), str("ed"), str("eh")) {
		return nil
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
	if host == "" || port <= 0 || port > 65535 || method == "" {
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
