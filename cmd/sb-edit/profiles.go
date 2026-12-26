package main

import (
	"encoding/json"
	"net/http"
	"os"
	"sort"
	"strings"
)

func cleanProfileName(s string) string {
	if !validLeaf(s) {
		return ""
	}
	if strings.HasSuffix(strings.ToLower(s), ".json") {
		s = s[:len(s)-5]
	}
	return profileID(s)
}

// A listed name is an exact ID. Only a newly supplied filename loses a suffix.
func profileID(s string) string {
	if strings.TrimSpace(s) == "" || !validLeaf(s) {
		return ""
	}
	return s
}

func (a *appState) handleProfiles(w http.ResponseWriter, r *http.Request, wd string) {
	pdir, err := resolveSafePath(wd, ".editor-profiles")
	if err != nil {
		apiError(w, 400, err)
		return
	}
	profilePath := func(name string) (string, error) {
		return resolveSafeFilePath(pdir, name+".json")
	}
	switch {
	case r.URL.Path == "/api/profiles" && r.Method == http.MethodGet:
		ents, err := safeEntries(wd, ".editor-profiles")
		if err != nil {
			if !os.IsNotExist(err) {
				fileError(w, err)
				return
			}
			sendJSON(w, 200, map[string]any{"profiles": []any{}})
			return
		}
		type pi struct {
			Name  string `json:"name"`
			Bytes int64  `json:"bytes"`
			Mtime int64  `json:"mtime"`
		}
		list := make([]pi, 0, len(ents))
		for _, e := range ents {
			if e.Mode().IsRegular() && strings.HasSuffix(e.Name(), ".json") {
				list = append(list, pi{strings.TrimSuffix(e.Name(), ".json"), e.Size(), e.ModTime().UnixMilli()})
			}
		}
		sort.Slice(list, func(i, j int) bool { return list[i].Mtime > list[j].Mtime })
		sendJSON(w, 200, map[string]any{"profiles": list})

	case r.URL.Path == "/api/profiles/save" && r.Method == http.MethodPost:
		var body struct {
			Name       string
			Content    *string
			CreateOnly json.RawMessage `json:"createOnly"`
		}
		if err := readJSONBody(r, &body); err != nil {
			apiError(w, 400, err)
			return
		}
		flag := string(body.CreateOnly)
		if flag != "" && flag != "true" && flag != "false" {
			sendJSON(w, 400, map[string]any{"error": "createOnly 必须是布尔值"})
			return
		}
		nm := cleanProfileName(body.Name)
		if nm == "" {
			sendJSON(w, 400, map[string]any{"error": "方案名称不能为空"})
			return
		}
		if body.Content == nil {
			sendJSON(w, 400, map[string]any{"ok": false, "error": "content 必须为字符串"})
			return
		}
		if err := validateConfig([]byte(*body.Content)); err != nil {
			apiError(w, 400, err)
			return
		}
		path, err := profilePath(nm)
		if err != nil {
			apiError(w, 400, err)
			return
		}
		if err := os.MkdirAll(pdir, 0700); err != nil {
			fileError(w, err)
			return
		}
		if flag == "true" {
			err = atomicWrite(path, []byte(*body.Content), true)
			if os.IsExist(err) {
				sendJSON(w, 409, map[string]any{"code": "PROFILE_EXISTS", "error": "目标方案名已存在: " + nm})
				return
			}
		} else {
			_, err = saveWithBackup(wd, path, "profile_"+nm+".json", []byte(*body.Content))
		}
		if err != nil {
			apiError(w, 500, err)
			return
		}
		sendJSON(w, 200, map[string]any{"ok": true, "name": nm})

	case r.URL.Path == "/api/profiles/activate" && r.Method == http.MethodPost:
		var body struct {
			Name           string `json:"name"`
			ForceSkipCheck bool   `json:"forceSkipCheck"`
			TargetConfig   string `json:"targetConfig"`
		}
		if err := readJSONBody(r, &body); err != nil {
			apiError(w, 400, err)
			return
		}
		nm := profileID(body.Name)
		if nm == "" {
			sendJSON(w, 400, map[string]any{"ok": false, "error": "方案名称无效"})
			return
		}
		path, err := safeRegularFile(pdir, nm+".json")
		if err != nil {
			fileError(w, err)
			return
		}
		b, err := readLimited(path)
		if err != nil {
			fileError(w, err)
			return
		}
		targetRel := firstNonEmpty(body.TargetConfig, "config.json")
		cfgPath, err := resolveSafeFilePath(wd, targetRel)
		if err != nil {
			apiError(w, 400, err)
			return
		}
		if err := validateConfig(b); err != nil {
			sendJSON(w, 422, map[string]any{"ok": false, "error": err.Error(), "rel": targetRel})
			return
		}
		chk := runSingBoxCheck(wd, a.explicitBoxRoot, string(b))
		if chk.Skipped && !body.ForceSkipCheck {
			sendJSON(w, 409, map[string]any{"ok": false, "skipped": true, "needsConfirm": true, "error": chk.Output, "check": chk, "rel": targetRel})
			return
		}
		if !chk.OK && !chk.Skipped {
			sendJSON(w, 422, map[string]any{"rel": targetRel, "ok": false, "error": "该方案未通过 sing-box check", "check": chk})
			return
		}
		if _, err := saveWithBackup(wd, cfgPath, targetRel+".pre-profile", b); err != nil {
			apiError(w, 500, err)
			return
		}
		a.recordWrite(cfgPath)
		sendJSON(w, 200, map[string]any{"ok": true, "name": nm, "content": string(b), "check": chk})

	case r.URL.Path == "/api/profiles/delete" && r.Method == http.MethodPost:
		var body struct {
			Name string `json:"name"`
		}
		if err := readJSONBody(r, &body); err != nil {
			apiError(w, 400, err)
			return
		}
		nm := profileID(body.Name)
		if nm == "" {
			sendJSON(w, 400, map[string]any{"error": "方案名称不能为空"})
			return
		}
		path, err := safeRegularFile(pdir, nm+".json")
		if err != nil {
			fileError(w, err)
			return
		}
		if err := os.Remove(path); err != nil {
			fileError(w, err)
			return
		}
		sendJSON(w, 200, map[string]any{"ok": true})

	case r.URL.Path == "/api/profiles/rename" && r.Method == http.MethodPost:
		var body struct{ From, To string }
		if err := readJSONBody(r, &body); err != nil {
			apiError(w, 400, err)
			return
		}
		f, t := profileID(body.From), cleanProfileName(body.To)
		if f == "" || t == "" {
			sendJSON(w, 400, map[string]any{"error": "名称不能为空"})
			return
		}
		srcPath, err := safeRegularFile(pdir, f+".json")
		if err != nil {
			fileError(w, err)
			return
		}
		dstPath, err := profilePath(t)
		if err != nil {
			apiError(w, 400, err)
			return
		}
		if f != t {
			if _, err := os.Lstat(dstPath); err == nil {
				sendJSON(w, 409, map[string]any{"error": "目标方案名已存在: " + t})
				return
			} else if !os.IsNotExist(err) {
				fileError(w, err)
				return
			}
			if err := os.Rename(srcPath, dstPath); err != nil {
				sendJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
		}
		sendJSON(w, 200, map[string]any{"ok": true, "name": t})

	default:
		status := 404
		switch r.URL.Path {
		case "/api/profiles", "/api/profiles/save", "/api/profiles/delete", "/api/profiles/activate", "/api/profiles/rename":
			status = 405
		}
		sendJSON(w, status, map[string]any{"ok": false, "error": "Method or profile endpoint not allowed"})
	}
}
