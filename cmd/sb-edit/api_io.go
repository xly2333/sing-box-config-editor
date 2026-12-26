package main

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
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
	isConfig := isCandidateConfigName(filepath.Base(full))
	if !isDataSubdir && isConfig && strings.TrimSpace(*body.Content) == "" {
		sendJSON(w, 400, map[string]any{"ok": false, "error": "配置不能为空"})
		return
	}
	// JSONC is itself a string in the HTTP envelope. Check its escapes as well,
	// without requiring a complete, syntactically valid draft for raw editing.
	if isConfig && strings.Contains(*body.Content, `\u`) {
		if _, err := cleanJSONC([]byte(*body.Content)); errors.Is(err, errInvalidUnicode) {
			apiError(w, 400, err)
			return
		}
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
	a.recordWrite(full)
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
	addCand := func(label string) {
		if _, exists := pathMap[label]; exists {
			return
		}
		if absPath, err := safeRegularFile(wd, label); err == nil {
			avail = append(avail, label)
			pathMap[label] = absPath
		}
	}
	addCand("sing-box.log")
	if ents, err := safeEntries(wd, "log"); err == nil {
		sort.Slice(ents, func(i, j int) bool { return ents[i].ModTime().After(ents[j].ModTime()) })
		count := 0
		for _, e := range ents {
			if e.Mode().IsRegular() && strings.HasSuffix(e.Name(), ".log") {
				addCand("log/" + e.Name())
				count++
				if count == 8 {
					break
				}
			}
		}
	}
	// A Box4 root may be the parent of wd. Only expose logs rooted inside wd.
	if br, err := filepath.Abs(detectBoxRoot(wd, a.explicitBoxRoot)); err == nil {
		if sub, err := filepath.Rel(wd, br); err == nil && filepath.IsLocal(sub) {
			for _, rel := range []string{"run/run.log", "run/runs.log", "run/error_sing-box.log", "run/check.log", "sbedit/sb-edit.log"} {
				if file, err := safeRegularFile(wd, filepath.Join(sub, rel)); err == nil {
					avail = append(avail, "box/"+rel)
					pathMap["box/"+rel] = file
				}
			}
		}
	}
	chosen := ""
	if reqRel != "" {
		if _, ok := pathMap[reqRel]; ok {
			chosen = reqRel
		} else if safe, err := resolveSafeFilePath(wd, reqRel); err != nil {
			apiError(w, 400, err)
			return
		} else if fi, err := os.Lstat(safe); err == nil && fi.Mode().IsRegular() && !linked(fi) {
			chosen, pathMap[reqRel] = reqRel, safe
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
