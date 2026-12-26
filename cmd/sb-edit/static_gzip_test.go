package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestServeStaticGzipsTextAssets(t *testing.T) {
	js := []byte(strings.Repeat("console.log('sb-edit');\n", 200))
	st := &appState{webFS: fstest.MapFS{
		"index.html":    {Data: []byte("<!doctype html><title>x</title>")},
		"assets/app.js": {Data: js},
	}}

	req := httptest.NewRequest("GET", "/assets/app.js", nil)
	req.Header.Set("Accept-Encoding", "gzip, deflate, br")
	rec := httptest.NewRecorder()
	st.serveStatic(rec, req)
	if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("expected gzip encoding for JS asset, got %q", got)
	}
	if rec.Body.Len() >= len(js) {
		t.Fatalf("gzip body (%d B) not smaller than source (%d B)", rec.Body.Len(), len(js))
	}
	zr, err := gzip.NewReader(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	plain, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	if err = zr.Close(); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(plain, js) {
		t.Fatal("decompressed body differs from embedded asset")
	}

	plainReq := httptest.NewRequest("GET", "/assets/app.js", nil)
	plainRec := httptest.NewRecorder()
	st.serveStatic(plainRec, plainReq)
	if plainRec.Header().Get("Content-Encoding") != "" || !bytes.Equal(plainRec.Body.Bytes(), js) {
		t.Fatal("client without gzip support must get the raw asset")
	}
}

func TestGzipQuality(t *testing.T) {
	for h, want := range map[string]bool{"*": true, "*;q=1, gzip;q=0": false, "GZip; Q=0.5, br": true, "gzip2": false, "gzip;q=bad": false, "br, gzip;q=0.000": false} {
		req := httptest.NewRequest("GET", "/", nil)
		req.Header.Set("Accept-Encoding", h)
		if acceptsGzip(req.Header) != want {
			t.Errorf("bad negotiation %q", h)
		}
	}
	if compressibleAsset("a.js", 1023) || !compressibleAsset("a.js", 1024) {
		t.Fatal("gzip threshold")
	}
}
