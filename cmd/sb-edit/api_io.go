package main

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
)

func (a *appState) handleWriteFile(w http.ResponseWriter, r *http.Request, wd string) {
	var body struct {
		Rel              string `json:"rel"`
		Content          string `json:"content"`
		Backup           *bool  `json:"backup"`
		CheckBeforeWrite bool   `json:"checkBeforeWrite"`
	}
	if err := readJSONBody(r, &body); err != nil {
		sendJSON(w, 400, map[string]any{"error": err.Error()})
		return
	}
	full, err := resolveSafeFilePath(wd, body.Rel)
	if err != nil {
		sendJSON(w, 400, map[string]any{"error": err.Error()})
		return
	}
	rootNorm, _ := filepath.Abs(wd)
	canonRel, relErr := filepath.Rel(rootNorm, full)
	if relErr != nil {
		sendJSON(w, 400, map[string]any{"error": relErr.Error()})
		return
	}
	canonSlash := strings.ToLower(filepath.ToSlash(canonRel))
	isDataSubdir := strings.HasPrefix(canonSlash, "source/") || strings.HasPrefix(canonSlash, "ruleset/")
	var chk *checkResult
	if body.CheckBeforeWrite && !isDataSubdir {
		res := runSingBoxCheck(wd, a.explicitBoxRoot, body.Content)
		chk = &res
		if !res.OK && !res.Skipped {
			sendJSON(w, 422, map[string]any{"ok": false, "error": "sing-box check 未通过，已阻止写入", "check": chk})
			return
		}
	}
	var backupName *string
	if body.Backup == nil || *body.Backup {
		if oldBytes, err := os.ReadFile(full); err == nil {
			bdir := filepath.Join(wd, ".editor-backups")
			_ = os.MkdirAll(bdir, 0755)
			safeBase := strings.NewReplacer("/", "_", "\\", "_").Replace(filepath.ToSlash(canonRel))
			bn := fmt.Sprintf("%s.%s.bak", safeBase, uniqueBackupStamp())
			if err := os.WriteFile(filepath.Join(bdir, bn), oldBytes, 0644); err == nil {
				backupName = &bn
				pruneBackups(bdir, 30)
			}
		}
	}
	if err := atomicWritePreservingMeta(full, []byte(body.Content)); err != nil {
		sendJSON(w, 500, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	sendJSON(w, 200, map[string]any{"ok": true, "rel": body.Rel, "backupName": backupName, "check": chk})
}

func (a *appState) handleLogs(w http.ResponseWriter, r *http.Request, wd string) {
	tail := 150
	if n, err := strconv.Atoi(r.URL.Query().Get("tail")); err == nil && n > 0 {
		if n > 1000 {
			n = 1000
		}
		tail = n
	}
	reqRel := strings.TrimSpace(r.URL.Query().Get("rel"))
	avail, pathMap := []string{}, map[string]string{}
	addCand := func(label, absPath string) {
		if _, exists := pathMap[label]; exists {
			return
		}
		if fi, err := os.Stat(absPath); err == nil && !fi.IsDir() {
			avail = append(avail, label)
			pathMap[label] = absPath
		}
	}
	addCand("sing-box.log", filepath.Join(wd, "sing-box.log"))
	if ents, err := os.ReadDir(filepath.Join(wd, "log")); err == nil {
		type lf struct {
			name string
			mt   int64
		}
		var sub []lf
		for _, e := range ents {
			if !e.IsDir() && strings.HasSuffix(e.Name(), ".log") {
				if fi, err := e.Info(); err == nil {
					sub = append(sub, lf{e.Name(), fi.ModTime().UnixMilli()})
				}
			}
		}
		sort.Slice(sub, func(i, j int) bool { return sub[i].mt > sub[j].mt })
		for i := 0; i < len(sub) && i < 8; i++ {
			addCand("log/"+sub[i].name, filepath.Join(wd, "log", sub[i].name))
		}
	}
	if runtime.GOOS != "windows" {
		br := detectBoxRoot(wd, a.explicitBoxRoot)
		for _, rel := range []string{"run/run.log", "run/runs.log", "run/error_sing-box.log", "run/check.log", "sbedit/sb-edit.log"} {
			addCand("box/"+rel, filepath.Join(br, filepath.FromSlash(rel)))
		}
	}
	chosen := ""
	if reqRel != "" {
		if _, ok := pathMap[reqRel]; ok {
			chosen = reqRel
		} else if safe, err := resolveSafeFilePath(wd, reqRel); err == nil {
			if fi, err := os.Stat(safe); err == nil && !fi.IsDir() {
				chosen, pathMap[reqRel] = reqRel, safe
			}
		}
	}
	if chosen == "" && len(avail) > 0 {
		chosen = avail[0]
	}
	var filePtr *string
	content := ""
	if chosen != "" {
		filePtr = &chosen
		content = readTailLines(pathMap[chosen], tail)
	}
	sendJSON(w, 200, map[string]any{"file": filePtr, "available": avail, "content": content})
}
