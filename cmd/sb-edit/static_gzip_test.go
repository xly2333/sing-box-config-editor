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
	plain, _ := io.ReadAll(zr)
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
