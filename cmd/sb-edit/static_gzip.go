package main

import (
	"bytes"
	"compress/gzip"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

// gzCache holds compressed copies of embedded (immutable) web assets keyed by path.
var gzCache sync.Map

func compressibleAsset(rel string, size int) bool {
	if size < 1024 {
		return false
	}
	switch strings.ToLower(filepath.Ext(rel)) {
	case ".js", ".css", ".html", ".svg", ".json", ".webmanifest":
		return true
	}
	return false
}

func acceptsGzip(header http.Header) bool {
	wildcard := false
	for _, item := range strings.Split(strings.Join(header.Values("Accept-Encoding"), ","), ",") {
		parts := strings.Split(item, ";")
		name := strings.TrimSpace(parts[0])
		q := 1.0
		for _, param := range parts[1:] {
			k, v, _ := strings.Cut(param, "=")
			if strings.EqualFold(strings.TrimSpace(k), "q") {
				q, _ = strconv.ParseFloat(strings.TrimSpace(v), 64)
			}
		}
		if strings.EqualFold(name, "gzip") {
			return q > 0 && q <= 1
		}
		if name == "*" {
			wildcard = q > 0 && q <= 1
		}
	}
	return wildcard
}

// writeStaticBody sends data gzip-encoded when the client accepts it; otherwise as-is.
func writeStaticBody(w http.ResponseWriter, r *http.Request, rel string, data []byte) {
	w.Header().Add("Vary", "Accept-Encoding")
	if !compressibleAsset(rel, len(data)) || !acceptsGzip(r.Header) {
		_, _ = w.Write(data)
		return
	}
	var gz []byte
	if v, ok := gzCache.Load(rel); ok {
		gz = v.([]byte)
	} else {
		var buf bytes.Buffer
		zw, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		if err != nil {
			_, _ = w.Write(data)
			return
		}
		if _, err = zw.Write(data); err != nil {
			_, _ = w.Write(data)
			return
		}
		if zw.Close() != nil {
			_, _ = w.Write(data)
			return
		}
		gz = buf.Bytes()
		gzCache.Store(rel, gz)
	}
	w.Header().Set("Content-Encoding", "gzip")
	_, _ = w.Write(gz)
}
