package main

import (
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

func isTrustedLoopbackRequest(r *http.Request) bool {
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		return true
	}
	orig := strings.TrimSpace(r.Header.Get("Origin"))
	if orig == "" {
		return true
	}
	u, err := url.Parse(orig)
	if err != nil {
		return false
	}
	h := strings.ToLower(u.Hostname())
	reqHost := strings.ToLower(strings.Split(r.Host, ":")[0])
	return h == "127.0.0.1" || h == "localhost" || h == "::1" || (reqHost != "" && h == reqHost)
}

func (a *appState) handleAPI(w http.ResponseWriter, r *http.Request) {
	if !isTrustedLoopbackRequest(r) {
		sendJSON(w, 403, map[string]any{"error": "Forbidden cross-origin request"})
		return
	}
	p, wd := r.URL.Path, a.getWorkDir()
	switch {
	case p == "/api/env" && r.Method == http.MethodGet:
		b4 := detectBox4(wd, a.explicitBoxRoot)
		bin := findSingBoxBin(wd, a.explicitBoxRoot)
		bn := "sing-box"
		if b4 != nil && b4.BinName != "" {
			bn = b4.BinName
		}
		var binPtr, verPtr *string
		if bin != "" {
			binPtr = &bin
			if v := getCoreVersion(bin); v != "" {
				verPtr = &v
			}
		}
		_, hs := os.Stat(filepath.Join(wd, "sing-box.start.vbs"))
		_, hp := os.Stat(filepath.Join(wd, "sing-box.stop.vbs"))
		sendJSON(w, 200, map[string]any{
			"adapter": "http", "backend": "sb-edit-go", "version": appVersion,
			"platform": detectPlatformLabel(b4 != nil), "workDir": wd,
			"configFiles": listWorkspaceConfigFiles(wd),
			"binPath": binPtr, "coreVersion": verPtr, "running": isProcessRunning(bn),
			"hasStartVbs": hs == nil, "hasStopVbs": hp == nil, "box4": b4,
		})
	case p == "/api/env/workdir" && r.Method == http.MethodPost:
		var body struct {
			WorkDir string `json:"workDir"`
		}
		if err := readJSONBody(r, &body); err != nil {
			sendJSON(w, 400, map[string]any{"error": err.Error()})
			return
		}
		nd, err := filepath.Abs(strings.TrimSpace(body.WorkDir))
		fi, err2 := os.Stat(nd)
		if err != nil || nd == "" || err2 != nil || !fi.IsDir() {
			sendJSON(w, 400, map[string]any{"error": "目录不存在: " + nd})
			return
		}
		if _, errCfg := os.Stat(filepath.Join(nd, "config.json")); errCfg != nil {
			if fiSub, errSub := os.Stat(filepath.Join(nd, "sing-box", "config.json")); errSub == nil && !fiSub.IsDir() {
				nd = filepath.Join(nd, "sing-box")
			}
		}
		a.setWorkDir(nd)
		sendJSON(w, 200, map[string]any{"ok": true, "workDir": nd})
	case p == "/api/fs/configs" && r.Method == http.MethodGet:
		sendJSON(w, 200, map[string]any{"files": listWorkspaceConfigFiles(wd)})
	case p == "/api/fs/list" && r.Method == http.MethodGet:
		a.handleListDir(w, r, wd)
	case p == "/api/fs/read" && r.Method == http.MethodGet:
		a.handleReadFile(w, r, wd)
	case p == "/api/fs/write" && r.Method == http.MethodPost:
		a.handleWriteFile(w, r, wd)
	case p == "/api/backups" && r.Method == http.MethodGet:
		a.handleBackups(w, wd)
	case p == "/api/backups/read" && r.Method == http.MethodGet:
		nm := filepath.Base(r.URL.Query().Get("name"))
		b, err := os.ReadFile(filepath.Join(wd, ".editor-backups", nm))
		if nm == "" || nm == "." || err != nil {
			sendJSON(w, 404, map[string]any{"error": "备份不存在"})
			return
		}
		sendJSON(w, 200, map[string]any{"name": nm, "content": string(b)})
	case p == "/api/core/check" && r.Method == http.MethodPost:
		var body struct {
			Content string `json:"content"`
		}
		if err := readJSONBody(r, &body); err != nil {
			sendJSON(w, 400, map[string]any{"error": err.Error()})
			return
		}
		sendJSON(w, 200, runSingBoxCheck(wd, a.explicitBoxRoot, body.Content))
	case p == "/api/service" && r.Method == http.MethodPost:
		var body struct {
			Action     string `json:"action"`
			ConfigFile string `json:"configFile"`
		}
		if err := readJSONBody(r, &body); err != nil {
			sendJSON(w, 400, map[string]any{"error": err.Error()})
			return
		}
		if body.Action == "" {
			body.Action = "status"
		}
		sendJSON(w, 200, controlService(wd, a.explicitBoxRoot, body.Action, body.ConfigFile))
	case p == "/api/logs" && r.Method == http.MethodGet:
		a.handleLogs(w, r, wd)
	case p == "/api/sub/fetch" && r.Method == http.MethodPost:
		a.handleSubFetch(w, r, wd)
	case strings.HasPrefix(p, "/api/profiles"):
		a.handleProfiles(w, r, wd)
	case p == "/api/box4/extra" || p == "/api/box4/fix-cgnat" || p == "/api/box4/update":
		a.handleBox4Extra(w, r, wd)
	default:
		sendJSON(w, 404, map[string]any{"error": "API endpoint not found"})
	}
}
