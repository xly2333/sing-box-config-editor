package main

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

func cleanProfileName(s string) string {
	s = strings.NewReplacer("/", "_", "\\", "_", "..", "").Replace(strings.TrimSpace(s))
	return strings.TrimSpace(strings.TrimSuffix(s, ".json"))
}

func (a *appState) handleProfiles(w http.ResponseWriter, r *http.Request, wd string) {
	pdir := filepath.Join(wd, ".editor-profiles")
	switch r.URL.Path {
	case "/api/profiles":
		ents, err := os.ReadDir(pdir)
		if err != nil { sendJSON(w, 200, map[string]any{"profiles": []any{}}); return }
		type pi struct { Name string `json:"name"`; Bytes int64 `json:"bytes"`; Mtime int64 `json:"mtime"` }
		list := make([]pi, 0, len(ents))
		for _, e := range ents {
			if !e.IsDir() && strings.HasSuffix(e.Name(), ".json") {
				if fi, err := e.Info(); err == nil {
					list = append(list, pi{strings.TrimSuffix(e.Name(), ".json"), fi.Size(), fi.ModTime().UnixMilli()})
				}
			}
		}
		sort.Slice(list, func(i, j int) bool { return list[i].Mtime > list[j].Mtime })
		sendJSON(w, 200, map[string]any{"profiles": list})

	case "/api/profiles/save":
		var body struct{ Name, Content string }
		if err := readJSONBody(r, &body); err != nil { sendJSON(w, 400, map[string]any{"error": err.Error()}); return }
		nm := cleanProfileName(body.Name)
		if nm == "" { sendJSON(w, 400, map[string]any{"error": "方案名称不能为空"}); return }
		_ = os.MkdirAll(pdir, 0755)
		if err := atomicWritePreservingMeta(filepath.Join(pdir, nm+".json"), []byte(body.Content)); err != nil {
			sendJSON(w, 500, map[string]any{"error": err.Error()}); return
		}
		sendJSON(w, 200, map[string]any{"ok": true, "name": nm})

	case "/api/profiles/activate":
		var body struct {
			Name         string `json:"name"`
			TargetConfig string `json:"targetConfig"`
		}
		if err := readJSONBody(r, &body); err != nil { sendJSON(w, 400, map[string]any{"error": err.Error()}); return }
		nm := cleanProfileName(body.Name)
		b, err := os.ReadFile(filepath.Join(pdir, nm+".json"))
		if nm == "" || err != nil { sendJSON(w, 404, map[string]any{"error": "方案不存在"}); return }
		targetRel := strings.TrimSpace(body.TargetConfig)
		if targetRel == "" {
			targetRel = "config.json"
		}
		cfgPath, err := resolveSafePath(wd, targetRel)
		if err != nil {
			sendJSON(w, 400, map[string]any{"error": err.Error()}); return
		}
		chk := runSingBoxCheck(wd, a.explicitBoxRoot, string(b))
		if !chk.OK && !chk.Skipped {
			sendJSON(w, 422, map[string]any{"ok": false, "error": "该方案未通过 sing-box check", "check": chk}); return
		}
		if oldB, err := os.ReadFile(cfgPath); err == nil {
			bdir := filepath.Join(wd, ".editor-backups")
			_ = os.MkdirAll(bdir, 0755)
			safeBase := strings.NewReplacer("/", "_", "\\", "_").Replace(targetRel)
			_ = os.WriteFile(filepath.Join(bdir, fmt.Sprintf("%s.pre-profile-%s.bak", safeBase, time.Now().Format("20060102-150405"))), oldB, 0644)
			pruneBackups(bdir, 30)
		}
		if err := atomicWritePreservingMeta(cfgPath, b); err != nil { sendJSON(w, 500, map[string]any{"error": err.Error()}); return }
		sendJSON(w, 200, map[string]any{"ok": true, "name": nm, "content": string(b), "check": chk})

	case "/api/profiles/delete":
		var body struct{ Name string `json:"name"` }
		if err := readJSONBody(r, &body); err != nil { sendJSON(w, 400, map[string]any{"error": err.Error()}); return }
		if err := os.Remove(filepath.Join(pdir, cleanProfileName(body.Name)+".json")); err != nil {
			sendJSON(w, 404, map[string]any{"error": "方案不存在"}); return
		}
		sendJSON(w, 200, map[string]any{"ok": true})

	case "/api/profiles/rename":
		var body struct{ From, To string }
		if err := readJSONBody(r, &body); err != nil { sendJSON(w, 400, map[string]any{"error": err.Error()}); return }
		f, t := cleanProfileName(body.From), cleanProfileName(body.To)
		if f == "" || t == "" { sendJSON(w, 400, map[string]any{"error": "名称不能为空"}); return }
		if err := os.Rename(filepath.Join(pdir, f+".json"), filepath.Join(pdir, t+".json")); err != nil {
			sendJSON(w, 500, map[string]any{"error": err.Error()}); return
		}
		sendJSON(w, 200, map[string]any{"ok": true, "name": t})
	}
}
