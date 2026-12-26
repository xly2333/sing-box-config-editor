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

func TestMissingStaticResources(t *testing.T) {
	st := &appState{webFS: fstest.MapFS{"index.html": {Data: []byte("app shell")}}}
	for _, target := range []string{"/assets/nonexistent.js", "/assets/unknown", "/missing.js?v=1",
		"/a.MJS", "/a.css", "/a.map", "/a.svg", "/a.png", "/a.ico", "/a.woff2", "/a.webmanifest", "/a.json"} {
		rec := httptest.NewRecorder()
		st.serveStatic(rec, httptest.NewRequest("GET", target, nil))
		if rec.Code != 404 || strings.Contains(rec.Header().Get("Content-Type"), "text/html") || rec.Body.String() == "app shell" {
			t.Errorf("missing resource fell back to app shell: %s", target)
		}
	}
	rec := httptest.NewRecorder()
	st.serveStatic(rec, httptest.NewRequest("GET", "/editor/config", nil))
	if rec.Code != 200 || rec.Body.String() != "app shell" {
		t.Fatal("client route must still load the app shell")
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
