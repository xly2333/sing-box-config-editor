package main

import (
	"bytes"
	"compress/gzip"
	"net/http"
	"path/filepath"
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

// writeStaticBody sends data gzip-encoded when the client accepts it; otherwise as-is.
func writeStaticBody(w http.ResponseWriter, r *http.Request, rel string, data []byte) {
	w.Header().Add("Vary", "Accept-Encoding")
	if !compressibleAsset(rel, len(data)) || !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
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
		_, _ = zw.Write(data)
		_ = zw.Close()
		gz = buf.Bytes()
		gzCache.Store(rel, gz)
	}
	w.Header().Set("Content-Encoding", "gzip")
	_, _ = w.Write(gz)
}
