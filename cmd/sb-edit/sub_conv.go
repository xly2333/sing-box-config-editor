package main

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

func parseUserinfoHeader(h string) map[string]int64 {
	if strings.TrimSpace(h) == "" { return nil }
	res := map[string]int64{}
	for _, seg := range strings.Split(h, ";") {
		kv := strings.SplitN(strings.TrimSpace(seg), "=", 2)
		if len(kv) == 2 {
			if n, err := strconv.ParseInt(strings.TrimSpace(kv[1]), 10, 64); err == nil {
				res[strings.ToLower(strings.TrimSpace(kv[0]))] = n
			}
		}
	}
	if len(res) == 0 { return nil }
	return res
}

func dedupOutboundTags(obs []map[string]any) []map[string]any {
	seen := map[string]int{}
	for _, ob := range obs {
		tag, _ := ob["tag"].(string)
		if tag == "" { tag = "node" }
		seen[tag]++
		if seen[tag] > 1 { ob["tag"] = fmt.Sprintf("%s #%d", tag, seen[tag]) }
	}
	return obs
}

func convertSubBody(rawText string) (string, []map[string]any) {
	tr := strings.TrimSpace(rawText)
	lines := strings.Split(strings.ReplaceAll(tr, "\r\n", "\n"), "\n")
	i := 0
	for i < len(lines) && (strings.TrimSpace(lines[i]) == "" || strings.HasPrefix(strings.TrimSpace(lines[i]), "#")) { i++ }
	nc := strings.TrimSpace(strings.Join(lines[i:], "\n"))
	if strings.HasPrefix(nc, "{") {
		var obj struct{ Outbounds []map[string]any `json:"outbounds"` }
		if json.Unmarshal([]byte(nc), &obj) == nil && len(obj.Outbounds) > 0 { return "sing-box-json", obj.Outbounds }
	} else if strings.HasPrefix(nc, "[") {
		var arr []map[string]any
		if json.Unmarshal([]byte(nc), &arr) == nil && len(arr) > 0 { return "sing-box-array", arr }
	}
	if strings.Contains(tr, "proxies:") {
		if obs := parseClashYAMLProxies(tr); len(obs) > 0 { return "clash-yaml", dedupOutboundTags(obs) }
	}
	parseL := func(s string) []map[string]any {
		var obs []map[string]any
		for _, l := range strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n") {
			if ob := parseShareURI(l); ob != nil { obs = append(obs, ob) }
		}
		return obs
	}
	if obs := parseL(tr); len(obs) > 0 { return "share-links", dedupOutboundTags(obs) }
	if dec, err := decodeB64Loose(tr); err == nil {
		if obs := parseL(string(dec)); len(obs) > 0 { return "base64-links", dedupOutboundTags(obs) }
	}
	return "unknown", nil
}
