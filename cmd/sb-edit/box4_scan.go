package main

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

var shellPrefix = regexp.MustCompile(`^[ \t]*(?:export[ \t]+)?([a-zA-Z_][a-zA-Z_0-9]*)[ \t]*=[ \t]*`)

type shellWord struct {
	start, end int
	value      string
}
type assignment struct {
	key             string
	start, end      int // exact byte range of RHS, excluding whitespace and trailing comment
	array, compound bool
	words           []shellWord
}

func (a assignment) value() string {
	var vals []string
	for _, word := range a.words {
		vals = append(vals, word.value)
	}
	return strings.TrimSpace(strings.ReplaceAll(strings.Join(vals, " "), "\n", " "))
}

// Scan data assignments without evaluating expansions or sourcing root scripts.
func scanAssignments(src string) ([]assignment, error) {
	var out []assignment
	for pos := 0; pos < len(src); {
		line, _, _ := strings.Cut(src[pos:], "\n")
		m := shellPrefix.FindStringSubmatchIndex(line)
		if m == nil {
			pos += len(line) + 1
			continue
		}
		a := assignment{key: line[m[2]:m[3]], start: pos + m[1]}
		i := a.start
		a.array = i < len(src) && src[i] == '('
		if a.array {
			i++
		}
		closed := false
		for {
			for i < len(src) && (src[i] == ' ' || src[i] == '\t' || a.array && src[i] == '\n') {
				i++
			}
			if i == len(src) || src[i] == '\n' {
				break
			}
			if src[i] == '#' && (i > a.start || m[1] > 0 && line[m[1]-1] != '=') {
				comment, _, _ := strings.Cut(src[i:], "\n")
				i += len(comment)
				continue
			}
			if a.array && src[i] == ')' {
				i++
				closed = true
				break
			}
			start := i
			var quote byte
			var word strings.Builder
			for i < len(src) {
				ch := src[i]
				if quote == 0 && (ch == ' ' || ch == '\t' || ch == '\n' || a.array && ch == ')') {
					break
				}
				i++
				if ch == '\\' && quote != '\'' {
					if i >= len(src) {
						return nil, fmt.Errorf("%s 转义未结束", a.key)
					}
					next := src[i]
					if quote == 0 || strings.ContainsRune("\"\\$`\n", rune(next)) {
						i++
						if next != '\n' {
							word.WriteByte(next)
						}
						continue
					}
				}
				if quote != 0 && ch == quote {
					quote = 0
					continue
				}
				if quote == 0 {
					if ch == '\'' || ch == '"' {
						quote = ch
						continue
					}
					if strings.ContainsRune(";|&<>", rune(ch)) {
						a.compound = true
					}
				}
				word.WriteByte(ch)
			}
			if quote != 0 {
				return nil, fmt.Errorf("%s 引号未闭合，拒绝改写", a.key)
			}
			a.words = append(a.words, shellWord{start, i, word.String()})
			a.end = i
		}
		if a.array {
			if !closed {
				return nil, fmt.Errorf("%s 数组未闭合", a.key)
			}
			a.end = i
			rest, _, _ := strings.Cut(src[i:], "\n")
			if r := strings.TrimSpace(rest); r != "" && !strings.HasPrefix(r, "#") {
				a.compound = true
			}
			i += len(rest)
		} else if len(a.words) > 1 {
			a.compound = true
		}
		if a.end == 0 {
			a.end = a.start
		}
		out = append(out, a)
		pos = i + 1
	}
	return out, nil
}

func parseShellKV(src string) map[string]string {
	out := map[string]string{}
	entries, _ := scanAssignments(string(normalizeLFBytes([]byte(src))))
	for _, a := range entries {
		out[a.key] = a.value()
	}
	return out
}

func patchAssignment(src, key, formatted string) (string, error) {
	entries, err := scanAssignments(src)
	if err != nil {
		return "", err
	}
	for i := len(entries) - 1; i >= 0; i-- {
		a := entries[i]
		if a.key != key {
			continue
		}
		if a.array || a.compound {
			return "", fmt.Errorf("%s 不是简单标量赋值", key)
		}
		suffix := src[a.end:]
		if strings.HasPrefix(suffix, "#") {
			suffix = " " + suffix
		}
		return src[:a.start] + formatted + suffix, nil
	}
	if src != "" && !strings.HasSuffix(src, "\n") {
		src += "\n"
	}
	return src + key + "=" + formatted + "\n", nil
}

const cgnat8 = "100.0.0.0/8"
const splitNet = "100.0.0.0/10 100.128.0.0/9"

func isBypass(key string) bool {
	return key == "BYPASS_IPv4_LIST" || key == "BYPASS_IPV4" || key == "intranet"
}

func hasCGNAT(s string) bool {
	for _, field := range strings.Fields(s) {
		if field == cgnat8 {
			return true
		}
	}
	return false
}

func rewriteCGNAT(src string) (string, error) {
	return rewriteBypass(src, func(string) bool { return true })
}
func rewriteBypass(src string, active func(string) bool) (string, error) {
	entries, err := scanAssignments(src)
	if err != nil {
		return "", err
	}
	var out strings.Builder
	last := 0
	for _, a := range entries {
		if !isBypass(a.key) || !active(a.key) || !hasCGNAT(a.value()) {
			continue
		}
		if a.compound {
			return "", errors.New("无法安全拆分复合表达式")
		}
		for _, word := range a.words {
			if !hasCGNAT(word.value) {
				continue
			}
			raw := src[word.start:word.end]
			var replacement string
			if a.array {
				if word.value != cgnat8 {
					return "", errors.New("数组元素包含多个网段")
				}
				replacement = `"100.0.0.0/10" "100.128.0.0/9"`
				if strings.HasPrefix(raw, "'") {
					replacement = strings.ReplaceAll(replacement, "\"", "'")
				}
			} else if word.value == cgnat8 && raw == cgnat8 {
				replacement = `"` + splitNet + `"`
			} else {
				// Replace only whole fields within a quoted list. Never consume a shared delimiter.
				if len(raw) < 2 || (raw[0] != '"' && raw[0] != '\'') || raw[len(raw)-1] != raw[0] {
					return "", errors.New("无法安全拆分标量")
				}
				var v strings.Builder
				v.WriteByte(raw[0])
				for s := raw[1 : len(raw)-1]; len(s) > 0; {
					j := strings.IndexAny(s, " \t\n")
					if j < 0 {
						j = len(s)
					}
					if s[:j] == cgnat8 {
						v.WriteString(splitNet)
					} else {
						v.WriteString(s[:j])
					}
					if j < len(s) {
						v.WriteByte(s[j])
						j++
					}
					s = s[j:]
				}
				v.WriteByte(raw[0])
				replacement = v.String()
			}
			out.WriteString(src[last:word.start])
			out.WriteString(replacement)
			last = word.end
		}
	}
	out.WriteString(src[last:])
	next := out.String()
	after, err := scanAssignments(next)
	if err != nil {
		return "", err
	}
	if len(after) != len(entries) {
		return "", errors.New("拆分后赋值数量不一致")
	}
	for i, a := range after {
		if !isBypass(a.key) || !active(a.key) {
			continue
		}
		expected := strings.Fields(entries[i].value())
		for j, s := range expected {
			if s == cgnat8 {
				expected[j] = splitNet
			}
		}
		if hasCGNAT(a.value()) || strings.Join(strings.Fields(a.value()), " ") != strings.Join(expected, " ") {
			return "", errors.New("CGNAT 拆分复核失败")
		}
	}
	return next, nil
}
