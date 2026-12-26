package main

import (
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
		Rel              string  `json:"rel"`
		Content          *string `json:"content"`
		CheckBeforeWrite bool    `json:"checkBeforeWrite"`
	}
	if err := readJSONBody(r, &body); err != nil {
		apiError(w, 400, err)
		return
	}
	if body.Content == nil {
		sendJSON(w, 400, map[string]any{"ok": false, "error": "content 必须为字符串"})
		return
	}
	full, err := resolveSafeFilePath(wd, body.Rel)
	if err != nil {
		apiError(w, 400, err)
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
	if !isDataSubdir && isCandidateConfigName(filepath.Base(full)) && strings.TrimSpace(*body.Content) == "" {
		sendJSON(w, 400, map[string]any{"ok": false, "error": "配置不能为空"})
		return
	}
	var chk *checkResult
	if body.CheckBeforeWrite && !isDataSubdir {
		res := runSingBoxCheck(wd, a.explicitBoxRoot, *body.Content)
		chk = &res
		if !res.OK && !res.Skipped {
			sendJSON(w, 422, map[string]any{"rel": body.Rel, "ok": false, "error": "sing-box check 未通过，已阻止写入", "check": chk})
			return
		}
	}
	backupName, err := saveWithBackup(wd, full, canonRel, []byte(*body.Content))
	if err != nil {
		apiError(w, 500, err)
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
