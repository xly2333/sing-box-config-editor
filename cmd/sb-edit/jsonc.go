package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"unicode/utf8"
)

// Replace comments with whitespace so "1/* ... */2" cannot become 12.
// Keep the comma until the next non-comment, non-space token is known.
func cleanJSONC(src []byte) ([]byte, error) {
	if !utf8.Valid(src) {
		return nil, errors.New("无效 UTF-8")
	}
	b := bytes.Clone(bytes.TrimPrefix(src, []byte("\uFEFF")))
	quoted, comma := false, -1
	for i := 0; i < len(b); i++ {
		c := b[i]
		if quoted {
			if c == '\\' {
				i++
			} else if c == '"' {
				quoted = false
			}
			continue
		}
		if c == '/' && i+1 < len(b) {
			switch b[i+1] {
			case '/':
				for i < len(b) && b[i] != '\n' && b[i] != '\r' {
					b[i] = ' '
					i++
				}
				continue
			case '*':
				j := bytes.Index(b[i+2:], []byte("*/"))
				if j < 0 {
					return nil, errors.New("JSONC 块注释未闭合")
				}
				end := i + j + 4
				for ; i < end; i++ {
					b[i] = ' '
				}
				i--
				continue
			}
		}
		switch c {
		case ' ', '\t', '\n', '\r':
			continue
		case '"':
			quoted = true
		case ',':
			// A trailing comma may only follow a value.
			j := i - 1
			for j >= 0 && bytes.IndexByte([]byte(" \t\r\n"), b[j]) >= 0 {
				j--
			}
			if j >= 0 && bytes.IndexByte([]byte("[{,:"), b[j]) < 0 {
				comma = i
				continue
			}
		case '}', ']':
			if comma >= 0 {
				b[comma] = ' '
			}
		}
		comma = -1
	}
	return b, nil
}

func decodeJSONC(data []byte, dst any) error {
	b, err := cleanJSONC(data)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, dst)
}

func validateConfig(data []byte) error {
	b, err := cleanJSONC(data)
	if err != nil {
		return err
	}
	if !json.Valid(b) || bytes.TrimSpace(b)[0] != '{' {
		return errors.New("配置必须是语法有效的 JSONC 顶层对象")
	}
	return nil
}
