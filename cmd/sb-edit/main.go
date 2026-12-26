package main

import (
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	sbedit "github.com/xly2333/sing-box-config-editor"
)

func isStaticResource(rel string) bool {
	switch strings.ToLower(path.Ext(rel)) {
	case ".js", ".mjs", ".css", ".map", ".svg", ".png", ".ico", ".woff2", ".webmanifest", ".json":
		return true
	}
	return rel == "assets" || strings.HasPrefix(rel, "assets/")
}

func (a *appState) serveStatic(w http.ResponseWriter, r *http.Request) {
	rel := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if rel == "" {
		rel = "index.html"
	}
	data, err := fs.ReadFile(a.webFS, rel)
	if err != nil {
		if isStaticResource(rel) {
			http.NotFound(w, r)
			return
		}
		rel = "index.html"
		data, err = fs.ReadFile(a.webFS, rel)
		if err != nil {
			http.Error(w, "WebUI assets missing", 500)
			return
		}
	}
	ct := mime.TypeByExtension(filepath.Ext(rel))
	if ct == "" {
		ct = http.DetectContentType(data)
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if strings.HasPrefix(rel, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	writeStaticBody(w, r, rel, data)
}

func detectDefaultWorkDir(explicitDir string) string {
	explicitDir = strings.TrimSpace(explicitDir)
	if explicitDir != "" {
		if abs, err := filepath.Abs(explicitDir); err == nil {
			return abs
		}
		return explicitDir
	}
	exePath, _ := os.Executable()
	exeDir := ""
	if exePath != "" {
		exeDir = filepath.Dir(exePath)
	}
	cands := []string{"/data/adb/box/sing-box", "/data/adb/box4/sing-box"}
	if exeDir != "" {
		cands = append(cands, exeDir, filepath.Join(exeDir, "sing-box"), filepath.Join(filepath.Dir(exeDir), "sing-box"), filepath.Dir(exeDir))
	}
	if wd, err := os.Getwd(); err == nil && wd != "" {
		cands = append(cands, wd)
	}
	cands = append(cands, "/etc/sing-box")
	for _, c := range cands {
		c = strings.TrimSpace(c)
		if c == "" {
			continue
		}
		if abs, err := filepath.Abs(c); err == nil {
			if fi, err := os.Stat(filepath.Join(abs, "config.json")); err == nil && !fi.IsDir() {
				return abs
			}
		}
	}
	if wd, err := os.Getwd(); err == nil && wd != "" {
		return wd
	}
	return "."
}

func isExistingInstance(baseURL, workDir string) bool {
	// Earlier builds ignore the query and may need several seconds to enumerate processes.
	client := &http.Client{
		Timeout:       8 * time.Second,
		Transport:     &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Get(baseURL + "/api/env?probe=identity")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var info struct{ Adapter, Backend, Version, WorkDir string }
	const limit = 64 << 10
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	return err == nil && len(data) <= limit && json.Unmarshal(data, &info) == nil &&
		info.Adapter == "http" && info.Backend == "sb-edit-go" && info.Version == appVersion &&
		filepath.IsAbs(info.WorkDir) && samePath(info.WorkDir, workDir)
}

func main() {
	boxRootEnv := os.Getenv("BOX4_ROOT")
	if boxRootEnv == "" {
		boxRootEnv = os.Getenv("BOX_ROOT")
	}
	host, port, dir, boxRoot := "127.0.0.1", 9099, os.Getenv("SINGBOX_DIR"), boxRootEnv
	autoOpen, noOpen := runtime.GOOS == "windows", false
	argv := os.Args[1:]
	for i := 0; i < len(argv); i++ {
		switch argv[i] {
		case "--port", "-p":
			if i+1 < len(argv) {
				if p, err := strconv.Atoi(argv[i+1]); err == nil && p > 0 && p <= 65535 {
					port = p
				}
				i++
			}
		case "--host", "-H":
			if i+1 < len(argv) {
				host = argv[i+1]
				i++
			}
		case "--dir", "-d":
			if i+1 < len(argv) {
				dir = argv[i+1]
				i++
			}
		case "--box-root":
			if i+1 < len(argv) {
				boxRoot = argv[i+1]
				i++
			}
		case "--open":
			autoOpen = true
		case "--no-open":
			noOpen = true
		case "--version", "-v":
			fmt.Println("sb-edit", appVersion)
			return
		}
	}
	webFS, err := fs.Sub(sbedit.DistFS, "dist")
	if err != nil {
		log.Fatalf("embed dist error: %v", err)
	}
	st := &appState{workDir: detectDefaultWorkDir(dir), explicitBoxRoot: boxRoot, listenHost: host, webFS: webFS}
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	url := fmt.Sprintf("http://%s", addr)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		if runtime.GOOS == "windows" && autoOpen && !noOpen && isExistingInstance(url, st.getWorkDir()) {
			if err := openBrowser(url); err != nil {
				log.Fatalf("[sb-edit] open %s: %v", url, err)
			}
			return
		}
		log.Fatalf("[sb-edit] failed to listen on %s: %v", addr, err)
	}
	log.Printf("[sb-edit %s] listening at %s | workDir=%s", appVersion, url, st.getWorkDir())
	if autoOpen && !noOpen {
		go func() {
			time.Sleep(350 * time.Millisecond)
			if err := openBrowser(url); err != nil {
				log.Printf("[sb-edit] open %s: %v", url, err)
			}
		}()
	}
	mux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			st.handleAPI(w, r)
			return
		}
		st.serveStatic(w, r)
	})
	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	log.Fatal(srv.Serve(ln))
}
