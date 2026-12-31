package main

import (
	"strconv"
	"strings"
)

func strField(m map[string]any, k string) string { v, _ := m[k].(string); return v }

func parsePort(v any) int {
	switch x := v.(type) {
	case float64:
		if x >= 1 && x <= 65535 && float64(int(x)) == x {
			return int(x)
		}
	case int:
		if x >= 1 && x <= 65535 {
			return x
		}
	case string:
		for _, ch := range x {
			if ch < '0' || ch > '9' {
				return 0
			}
		}
		n, err := strconv.ParseUint(x, 10, 16)
		if err == nil {
			return int(n)
		}
	}
	return 0
}
func stringList(v any) []string {
	var list []string
	switch x := v.(type) {
	case string:
		for _, p := range strings.Split(strings.Trim(strings.TrimSpace(x), "[]"), ",") {
			if val := strings.Trim(strings.TrimSpace(p), "\"'"); val != "" {
				list = append(list, val)
			}
		}
	case []any:
		for _, e := range x {
			if s, ok := e.(string); ok {
				list = append(list, stringList(s)...)
			}
		}
	}
	return list
}
func setALPN(tls map[string]any, v any) {
	if names := stringList(v); len(names) > 0 {
		tls["alpn"] = names
	}
}
func unsupportedNetwork(network string) bool {
	switch strings.ToLower(network) {
	case "xhttp", "splithttp":
		return true
	}
	return false
}

func attachTransport(ob map[string]any, network, path, host, service, early, header string) bool {
	if unsupportedNetwork(network) {
		return false
	}
	network = strings.ToLower(network)
	tr := map[string]any{"type": network}
	switch network {
	case "grpc":
		tr["service_name"] = firstNonEmpty(service, strings.TrimPrefix(path, "/"))
	case "ws", "httpupgrade":
		if host != "" {
			tr["headers"] = map[string]string{"Host": host}
		}
		if network == "ws" {
			if base, q, ok := strings.Cut(path, "?"); ok {
				var keep []string
				for _, part := range strings.Split(q, "&") {
					k, v, _ := strings.Cut(part, "=")
					if k == "ed" {
						early = firstNonEmpty(early, v)
					} else {
						keep = append(keep, part)
					}
				}
				path = base
				if len(keep) > 0 {
					path += "?" + strings.Join(keep, "&")
				}
			}
			if n, err := strconv.ParseUint(early, 10, 32); err == nil && n > 0 {
				tr["max_early_data"] = int(n)
				tr["early_data_header_name"] = firstNonEmpty(header, "Sec-WebSocket-Protocol")
			}
		}
		tr["path"] = firstNonEmpty(path, "/")
	case "h2", "http":
		tr["type"] = "http"
		tr["path"] = firstNonEmpty(path, "/")
		if hosts := stringList(host); len(hosts) > 0 {
			tr["host"] = hosts
		}
	default:
		return true
	}
	ob["transport"] = tr
	return true
}
