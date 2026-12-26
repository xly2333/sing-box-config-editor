package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

func extractHostname(hostPort string) string {
	h := strings.TrimSpace(hostPort)
	if h == "" {
		return ""
	}
	if parsed, _, err := net.SplitHostPort(h); err == nil {
		return strings.ToLower(strings.Trim(parsed, "[]"))
	}
	return strings.ToLower(strings.Trim(h, "[]"))
}

func isLoopbackHostname(h string) bool {
	return h == "127.0.0.1" || h == "localhost" || h == "::1"
}

func (a *appState) isTrustedRequest(r *http.Request) bool {
	reqHost := extractHostname(r.Host)
	// Defend against DNS rebinding when bound to loopback
	if a.isLoopbackListen() && reqHost != "" && !isLoopbackHostname(reqHost) {
		return false
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		return true
	}
	if sfs := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); sfs != "" && sfs != "same-origin" && sfs != "none" {
		return false
	}
	orig := strings.TrimSpace(r.Header.Get("Origin"))
	if orig == "" {
		return true
	}
	u, err := url.Parse(orig)
	if err != nil {
		return false
	}
	oh := strings.ToLower(strings.Trim(u.Hostname(), "[]"))
	if a.isLoopbackListen() {
		return isLoopbackHostname(oh)
	}
	return isLoopbackHostname(oh) || (reqHost != "" && oh == reqHost)
}

func (a *appState) handleAPI(w http.ResponseWriter, r *http.Request) {
	if !a.isTrustedRequest(r) {
		sendJSON(w, 403, map[string]any{"error": "Forbidden cross-origin or untrusted Host request"})
		return
	}
	switch r.URL.Path {
	case "/api/backups", "/api/backups/read", "/api/fs/write",
		"/api/box4/extra", "/api/box4/update", "/api/box4/fix-cgnat":
		w = &workspaceResponse{w, a.getWorkDir()}
	default:
		if r.URL.Path == "/api/profiles" || strings.HasPrefix(r.URL.Path, "/api/profiles/") {
			w = &workspaceResponse{w, a.getWorkDir()}
		}
	}
	var expected *string
	var scope struct {
		Expected json.RawMessage `json:"expectedWorkDir"`
	}
	if r.Method == http.MethodPost {
		b, err := requestBytes(r)
		if err == nil {
			if bytes.Equal(bytes.TrimSpace(b), []byte("null")) {
				sendJSON(w, 400, map[string]any{"error": "请求内容必须为 JSON 对象"})
				return
			}
			err = json.Unmarshal(b, &scope)
		}
		if err != nil {
			apiError(w, 400, err)
			return
		}
		if scope.Expected != nil {
			var dir string
			if err := json.Unmarshal(scope.Expected, &dir); err != nil {
				apiError(w, 400, err)
				return
			}
			expected = &dir
		}
		r.Body = &jsonPayload{io.NopCloser(bytes.NewReader(b)), b}
		if r.URL.Path != "/api/sub/fetch" && r.URL.Path != "/api/core/check" {
			a.serialAPI(w, r, expected)
			return
		}
	}
	a.dispatchAPI(w, r, expected)
}

// Serialize workspace changes, config writes and process transitions together.
// Subscription I/O runs outside this lock and rechecks the workspace at commit.
func (a *appState) serialAPI(w http.ResponseWriter, r *http.Request, expected *string) {
	a.svcMu.Lock()
	defer a.svcMu.Unlock()
	a.dispatchAPI(w, r, expected)
}

func samePath(x, y string) bool {
	if x == "" || y == "" {
		return false
	}
	x, e1 := filepath.Abs(x)
	y, e2 := filepath.Abs(y)
	if e1 != nil || e2 != nil {
		return false
	}
	if x == y || runtime.GOOS == "windows" && strings.EqualFold(x, y) {
		return true
	}
	// Windows can hand out an 8.3 short path for a temp directory while
	// EvalSymlinks returns its long spelling. Compare those spellings after
	// the lexical check so Go 1.27 does not reject an otherwise valid workspace.
	if runtime.GOOS == "windows" {
		cx, ex := filepath.EvalSymlinks(x)
		cy, ey := filepath.EvalSymlinks(y)
		return ex == nil && ey == nil && strings.EqualFold(cx, cy)
	}
	return false
}

func (a *appState) dispatchAPI(w http.ResponseWriter, r *http.Request, expected *string) {
	p, wd := r.URL.Path, a.getWorkDir()
	if scoped, ok := w.(*workspaceResponse); ok {
		scoped.dir = wd // Serialized writes may have waited for a workspace switch.
	}
	dirs := r.Header.Values("X-SB-WorkDir")
	if r.Method == http.MethodGet {
		dirs = append(dirs, r.URL.Query()["expectedWorkDir"]...)
	}
	if expected != nil {
		dirs = append(dirs, *expected)
	}
	for _, v := range dirs {
		if !samePath(wd, strings.TrimSpace(v)) {
			sendJSON(w, 409, map[string]any{"code": "WORKSPACE_MISMATCH", "workDir": wd, "error": "workDir mismatch"})
			return
		}
	}
	switch {
	case p == "/api/env" && r.Method == http.MethodGet:
		if r.URL.Query().Get("probe") == "identity" {
			// Launchers only need workspace identity. Skip core version and process discovery.
			sendJSON(w, http.StatusOK, map[string]any{
				"adapter": "http", "backend": "sb-edit-go", "version": appVersion, "workDir": wd,
			})
			return
		}
		b4 := detectBox4(wd, a.explicitBoxRoot)
		bin := findSingBoxBin(wd, a.explicitBoxRoot)
		var binPtr, verPtr *string
		if bin != "" {
			binPtr = &bin
			if v := getCoreVersion(bin); v != "" {
				verPtr = &v
			}
		}
		_, hs := safeRegularFile(wd, "sing-box.start.vbs")
		_, hp := safeRegularFile(wd, "sing-box.stop.vbs")
		sendJSON(w, 200, map[string]any{
			"adapter": "http", "backend": "sb-edit-go", "version": appVersion,
			"platform": detectPlatformLabel(b4 != nil), "workDir": wd,
			"configFiles": listWorkspaceConfigFiles(wd),
			"binPath":     binPtr, "coreVersion": verPtr, "running": workspaceRunning(wd, a.explicitBoxRoot),
			"hasStartVbs": hs == nil, "hasStopVbs": hp == nil, "box4": b4,
		})
	case p == "/api/env/workdir" && r.Method == http.MethodPost:
		var body struct {
			WorkDir string `json:"workDir"`
		}
		if err := readJSONBody(r, &body); err != nil {
			apiError(w, 400, err)
			return
		}
		rawDir := strings.TrimSpace(body.WorkDir)
		if rawDir == "" {
			sendJSON(w, 400, map[string]any{"error": "目录路径不能为空"})
			return
		}
		nd, err := filepath.Abs(rawDir)
		if err != nil || nd == "" || checkPathComponents(nd) != nil {
			apiError(w, 400, errUnsafePath)
			return
		}
		fi, err2 := os.Lstat(nd)
		if err2 != nil || !fi.IsDir() {
			sendJSON(w, 400, map[string]any{"error": "目录不存在: " + nd})
			return
		}
		if _, errCfg := safeRegularFile(nd, "config.json"); os.IsNotExist(errCfg) {
			if _, errSub := safeRegularFile(nd, "sing-box/config.json"); errSub == nil {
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
		nm := r.URL.Query().Get("name")
		if nm == "" || nm == "." || nm == ".." {
			sendJSON(w, 404, map[string]any{"error": "备份不存在"})
			return
		}
		if !validLeaf(nm) {
			apiError(w, 400, errUnsafePath)
			return
		}
		full, err := resolveSafeFilePath(wd, ".editor-backups/"+nm)
		if err != nil {
			apiError(w, 400, err)
			return
		}
		b, err := readWorkspaceText(full)
		if err != nil {
			readFileError(w, wd, nm, err)
			return
		}
		sendJSON(w, 200, map[string]any{"name": nm, "content": string(b)})
	case p == "/api/core/check" && r.Method == http.MethodPost:
		var body struct {
			Content string `json:"content"`
		}
		if err := readJSONBody(r, &body); err != nil {
			apiError(w, 400, err)
			return
		}
		if strings.TrimSpace(body.Content) == "" {
			sendJSON(w, 400, map[string]any{"error": "content 不能为空"})
			return
		}
		sendJSON(w, 200, runSingBoxCheck(wd, a.explicitBoxRoot, body.Content))
	case p == "/api/service" && r.Method == http.MethodPost:
		var body struct {
			Action     string `json:"action"`
			ConfigFile string `json:"configFile"`
		}
		if err := readJSONBody(r, &body); err != nil {
			apiError(w, 400, err)
			return
		}
		switch body.Action {
		case "":
			body.Action = "status"
		case "start", "stop", "restart", "status", "recover", "emergency-recover":
		default:
			sendJSON(w, 400, map[string]any{"error": "不支持的服务操作", "message": "不支持的服务操作"})
			return
		}
		if strings.TrimSpace(body.ConfigFile) != "" {
			if _, err := resolveSafeFilePath(wd, body.ConfigFile); err != nil {
				apiError(w, 400, err)
				return
			}
		}
		res := controlService(wd, a.explicitBoxRoot, body.Action, body.ConfigFile)
		sendJSON(w, 200, res)
	case p == "/api/logs" && r.Method == http.MethodGet:
		a.handleLogs(w, r, wd)
	case p == "/api/sub/fetch" && r.Method == http.MethodPost:
		a.handleSubFetch(w, r, wd)
	case p == "/api/profiles" || strings.HasPrefix(p, "/api/profiles/"):
		a.handleProfiles(w, r, wd)
	case p == "/api/box4/extra" || p == "/api/box4/fix-cgnat" || p == "/api/box4/update":
		a.handleBox4Extra(w, r, wd)
	default:
		switch p {
		case "/api/env", "/api/env/workdir", "/api/fs/configs", "/api/fs/list", "/api/fs/read", "/api/fs/write", "/api/backups", "/api/backups/read", "/api/core/check", "/api/service", "/api/logs", "/api/sub/fetch":
			sendJSON(w, 405, map[string]any{"ok": false, "error": "Method not allowed"})
		default:
			sendJSON(w, 404, map[string]any{"ok": false, "error": "API endpoint not found"})
		}
	}
}
