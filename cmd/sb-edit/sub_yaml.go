package main

import (
	"regexp"
	"strconv"
	"strings"
)

var clashHeader = regexp.MustCompile(`(?m)^[ \t]*(?:proxies|"proxies"|'proxies')[ \t]*:`)

// Split only at the current flow level. A quoted comma, colon or comment
// marker is data, and YAML single-quote escapes are doubled.
func yamlParts(s string, sep byte) ([]string, bool) {
	var parts []string
	var quote byte
	var stack []byte
	start := 0
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if quote != 0 {
			if quote == '"' && ch == '\\' {
				i++
				continue
			}
			if ch == quote {
				if quote == '\'' && i+1 < len(s) && s[i+1] == quote {
					i++
					continue
				}
				quote = 0
			}
			continue
		}
		if (ch == '"' || ch == '\'') && (i == 0 || strings.ContainsRune(" \t[{,:", rune(s[i-1]))) {
			quote = ch
			continue
		}
		if ch == '#' && (i == 0 || s[i-1] == ' ' || s[i-1] == '\t') {
			s = s[:i]
			break
		}
		switch ch {
		case '{', '[':
			stack = append(stack, ch)
		case '}', ']':
			if len(stack) == 0 || (ch == '}') != (stack[len(stack)-1] == '{') {
				return nil, false
			}
			stack = stack[:len(stack)-1]
		}
		if ch == sep && len(stack) == 0 && (sep != ':' || len(parts) == 0) {
			parts = append(parts, strings.TrimSpace(s[start:i]))
			start = i + 1
		}
	}
	parts = append(parts, strings.TrimSpace(s[start:]))
	return parts, quote == 0 && len(stack) == 0
}
func yamlScalar(s string) (string, bool) {
	s = strings.TrimSpace(s)
	if len(s) == 0 {
		return "", true
	}
	switch s[0] {
	case '"':
		v, e := strconv.Unquote(s)
		return v, e == nil
	case '\'':
		if len(s) < 2 || s[len(s)-1] != '\'' {
			return "", false
		}
		return strings.ReplaceAll(s[1:len(s)-1], "''", "'"), true
	case '&', '*', '!', '|', '>':
		return "", false
	}
	return s, true
}
func yamlPair(s string) (string, string, bool) {
	p, ok := yamlParts(s, ':')
	if !ok || len(p) != 2 {
		return "", "", false
	}
	key, ok := yamlScalar(p[0])
	return key, p[1], ok && key != ""
}
func yamlValue(m map[string]string, key, s string, depth int) bool {
	if depth > 32 {
		return false
	}
	if strings.HasPrefix(s, "{") || strings.HasPrefix(s, "[") {
		if len(s) < 2 || s[0] == '{' && s[len(s)-1] != '}' || s[0] == '[' && s[len(s)-1] != ']' {
			return false
		}
		parts, ok := yamlParts(s[1:len(s)-1], ',')
		if !ok {
			return false
		}
		var vals []string
		for _, part := range parts {
			if part == "" {
				continue
			}
			if s[0] == '{' {
				k, v, ok := yamlPair(part)
				if key != "" {
					k = key + "." + k
				}
				if !ok || !yamlValue(m, k, v, depth+1) {
					return false
				}
			} else {
				val, ok := yamlScalar(part)
				if !ok {
					return false
				}
				vals = append(vals, val)
			}
		}
		if s[0] == '{' {
			return true
		}
		s = strings.Join(vals, ",")
	}
	if _, exists := m[key]; exists {
		return false
	}
	v, ok := yamlScalar(s)
	m[key] = v
	return ok
}
func parseClashYAMLProxies(text string, c *conversion) {
	loc := clashHeader.FindStringIndex(text)
	if loc == nil {
		return
	}
	lines := strings.Split(text[loc[1]:], "\n")
	type level struct {
		indent int
		key    string
	}
	var parents []level
	var item map[string]string
	valid := true
	flush := func() {
		if item == nil {
			return
		}
		if valid {
			c.add(clashMapToSingBox(item), "Clash 节点无效或传输不受支持（含 XHTTP / SplitHTTP）")
		} else {
			c.add(nil, "Clash YAML 结构无效")
		}
		item = nil
		valid = true
		parents = nil
	}
	itemIndent := -1
	for i, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if i == 0 {
			// The flow sequence may span several physical lines.
			var flow strings.Builder
			for j, l := range lines {
				if j > 0 && l != "" && l[0] != ' ' && l[0] != '\t' && l[0] != ']' && l[0] != '#' && l[0] != '{' {
					break
				}
				trimmed := strings.TrimSpace(l)
				if strings.HasPrefix(trimmed, "#") {
					continue
				}
				flow.WriteString(trimmed)
				flow.WriteByte(' ')
				if strings.HasSuffix(trimmed, "]") {
					break
				}
			}
			parts, ok := yamlParts(flow.String(), 0)
			if !ok || len(parts) != 1 || !strings.HasPrefix(parts[0], "[") || !strings.HasSuffix(parts[0], "]") {
				c.add(nil, "无法解析 proxies 数组")
				return
			}
			entries, ok := yamlParts(parts[0][1:len(parts[0])-1], ',')
			if !ok {
				c.add(nil, "无法解析 proxies 数组")
				return
			}
			for _, entry := range entries {
				if entry == "" {
					continue
				}
				item = map[string]string{}
				valid = strings.HasPrefix(entry, "{") && yamlValue(item, "", entry, 0)
				flush()
			}
			return
		}
		indent := len(raw) - len(strings.TrimLeft(raw, " \t"))
		dash := line == "-" || strings.HasPrefix(line, "- ")
		if !dash && indent == 0 {
			break
		}
		if dash && (itemIndent < 0 || indent == itemIndent) {
			flush()
			itemIndent = indent
			item = map[string]string{}
			rest := strings.TrimLeft(line[1:], " \t")
			indent += len(line) - len(rest)
			line = rest
			if line == "" {
				continue
			}
			if line[0] == '{' {
				parts, ok := yamlParts(line, 0)
				valid = ok && len(parts) == 1 && yamlValue(item, "", parts[0], 0)
				continue
			}
			dash = false
		}
		if item == nil || indent <= itemIndent {
			c.add(nil, "Clash 列表缩进无效")
			return
		}
		for len(parents) > 0 {
			p := parents[len(parents)-1]
			if indent > p.indent || dash && indent == p.indent {
				break
			}
			parents = parents[:len(parents)-1]
		}
		prefix := ""
		if len(parents) > 0 {
			prefix = parents[len(parents)-1].key
		}
		if dash {
			parts, ok := yamlParts(strings.TrimSpace(line[1:]), 0)
			if !ok || prefix == "" || len(parts) != 1 {
				valid = false
				continue
			}
			v, ok := yamlScalar(parts[0])
			if !ok {
				valid = false
				continue
			}
			if item[prefix] != "" {
				item[prefix] += ","
			}
			item[prefix] += v
			continue
		}
		key, value, ok := yamlPair(line)
		if !ok {
			valid = false
			continue
		}
		if prefix != "" {
			key = prefix + "." + key
		}
		if value == "" {
			if len(parents) >= 32 {
				valid = false
				continue
			}
			parents = append(parents, level{indent, key})
		} else if !yamlValue(item, key, value, 0) {
			valid = false
		}
	}
	flush()
}
