package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"path/filepath"
	"regexp"
	"strconv"
	"unicode/utf8"
)

var errInvalidUnicode = errors.New("无效 UTF-8 或未配对的 UTF-16 代理项")

// encoding/json replaces isolated surrogates with U+FFFD. Inspect escapes before
// decoding, skipping escaped backslashes so literal text like `\\uD800` survives.
func validSurrogates(b []byte) bool {
	for {
		i := bytes.IndexByte(b, '\\')
		if i < 0 || i+1 == len(b) {
			return true
		}
		b = b[i+1:]
		if b[0] != 'u' {
			b = b[1:]
			continue
		}
		if len(b) < 5 {
			return false
		}
		u, err := strconv.ParseUint(string(b[1:5]), 16, 16)
		if err != nil || (u >= 0xdc00 && u <= 0xdfff) {
			return false
		}
		b = b[5:]
		if u >= 0xd800 && u <= 0xdbff {
			if len(b) < 6 || b[0] != '\\' || b[1] != 'u' {
				return false
			}
			low, err := strconv.ParseUint(string(b[2:6]), 16, 16)
			if err != nil || low < 0xdc00 || low > 0xdfff {
				return false
			}
			b = b[6:]
		}
	}
}

// Replace comments with whitespace so "1/* ... */2" cannot become 12.
// Keep the comma until the next non-comment, non-space token is known.
func cleanJSONC(src []byte) ([]byte, error) {
	if !utf8.Valid(src) {
		return nil, errors.New("无效 UTF-8")
	}
	b := bytes.Clone(bytes.TrimPrefix(src, []byte("\uFEFF")))
	quoteStart, comma := -1, -1
	for i := 0; i < len(b); i++ {
		c := b[i]
		if quoteStart >= 0 {
			if c == '\\' {
				i++
			} else if c == '"' {
				if !validSurrogates(b[quoteStart:i]) {
					return nil, errInvalidUnicode
				}
				quoteStart = -1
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
			quoteStart = i + 1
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
	if quoteStart >= 0 && !validSurrogates(b[quoteStart:]) {
		return nil, errInvalidUnicode
	}
	return b, nil
}

// Only JSON(C) files and their flattened backups carry inner JSON escapes.
// Draft syntax may be incomplete, so leave other parser errors to validation.
var jsonFileName = regexp.MustCompile("(?i)\\.jsonc?(?:\\.(?:[^/]+\\.)?bak)?$")

func checkFileUnicode(path string, data []byte) error {
	if jsonFileName.MatchString(filepath.Base(path)) && bytes.Contains(data, []byte("\\u")) {
		if _, err := cleanJSONC(data); errors.Is(err, errInvalidUnicode) {
			return err
		}
	}
	return nil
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
