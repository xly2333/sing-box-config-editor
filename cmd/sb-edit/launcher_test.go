package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLauncherIdentity(t *testing.T) {
	app := &appState{workDir: t.TempDir()}
	const path = "/api/env?probe=identity"
	got := expect(t, request(app, path, nil), 200)
	if len(got) != 4 || got["adapter"] != "http" || got["backend"] != "sb-edit-go" ||
		got["version"] != appVersion || got["workDir"] != app.getWorkDir() {
		t.Fatal("launcher must receive only the four identity fields")
	}
	expect(t, request(app, path, nil, t.TempDir()), 409)
	server := httptest.NewServer(http.HandlerFunc(app.handleAPI))
	defer server.Close()
	if !isExistingInstance(server.URL, app.getWorkDir()) {
		t.Fatal("matching editor rejected")
	}
	app.setWorkDir(t.TempDir())
	if isExistingInstance(server.URL, got["workDir"].(string)) {
		t.Fatal("another workspace accepted")
	}
}

func TestLauncherSlowAndForeignServices(t *testing.T) {
	wd := t.TempDir()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("probe") != "identity" {
			t.Error("missing identity probe")
		}
		info := fields{"adapter": "http", "backend": "sb-edit-go", "version": appVersion, "workDir": wd}
		switch r.URL.Path {
		case "/slow/api/env":
			time.Sleep(1500 * time.Millisecond)
		case "/redirect/api/env":
			http.Redirect(w, r, "/ok/api/env?probe=identity", http.StatusFound)
			return
		case "/html/api/env":
			_, _ = w.Write([]byte("<html></html>"))
			return
		case "/adapter/api/env":
			info["adapter"] = "offline"
		case "/backend/api/env":
			info["backend"] = "foreign"
		case "/version/api/env":
			info["version"] = "other"
		case "/relative/api/env":
			info["workDir"] = "."
		case "/large/api/env":
			info["padding"] = strings.Repeat("x", 64<<10)
		case "/error/api/env":
			sendJSON(w, http.StatusServiceUnavailable, info)
			return
		}
		sendJSON(w, http.StatusOK, info)
	}))
	defer srv.Close()
	if isExistingInstance(srv.URL+"/relative", ".") {
		t.Fatal("relative path cannot establish workspace identity")
	}
	for _, name := range []string{"slow", "redirect", "html", "adapter", "backend", "version", "large", "error"} {
		t.Run(name, func(t *testing.T) {
			if isExistingInstance(srv.URL+"/"+name, wd) != (name == "slow") {
				t.Fatal("wrong editor reuse decision")
			}
		})
	}
}
