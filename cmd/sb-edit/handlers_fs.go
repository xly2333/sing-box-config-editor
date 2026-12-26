package main

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sort"
)

func (a *appState) handleReadFile(w http.ResponseWriter, r *http.Request, wd string) {
	rel := r.URL.Query().Get("rel")
	// A missing companion may be created by the editor. Scope that result too.
	readError := func(err error) {
		status := http.StatusInternalServerError
		switch {
		case os.IsNotExist(err):
			status = http.StatusNotFound
		case errors.Is(err, errTooLarge):
			status = http.StatusRequestEntityTooLarge
		}
		sendJSON(w, status, map[string]any{"ok": false, "workDir": wd, "error": err.Error()})
	}
	full, err := resolveSafeFilePath(wd, rel)
	if err != nil {
		sendJSON(w, 400, map[string]any{"workDir": wd, "error": err.Error()})
		return
	}
	fi, err := os.Stat(full)
	if err != nil {
		readError(err)
		return
	}
	if fi.IsDir() {
		sendJSON(w, 400, map[string]any{"workDir": wd, "error": "目标路径是目录而非文件: " + rel})
		return
	}
	b, err := readLimited(full)
	if err != nil {
		readError(err)
		return
	}
	sendJSON(w, 200, map[string]any{
		"workDir": wd, "rel": rel, "content": string(b), "bytes": fi.Size(), "mtime": fi.ModTime().UnixMilli(),
	})
}

func (a *appState) handleListDir(w http.ResponseWriter, r *http.Request, wd string) {
	rel, target := r.URL.Query().Get("rel"), wd
	if rel != "" && rel != "." {
		var err error
		if target, err = resolveSafePath(wd, rel); err != nil {
			sendJSON(w, 400, map[string]any{"error": err.Error()})
			return
		}
	}
	info, err := os.Stat(target)
	if err != nil {
		fileError(w, err)
		return
	}
	if !info.IsDir() {
		sendJSON(w, 400, map[string]any{"ok": false, "error": "目标不是目录"})
		return
	}
	ents, err := os.ReadDir(target)
	if err != nil {
		fileError(w, err)
		return
	}
	out := make([]map[string]any, 0, len(ents))
	for _, e := range ents {
		t := "file"
		var sz, mt int64
		if fi, err := os.Stat(filepath.Join(target, e.Name())); err == nil {
			if fi.IsDir() {
				t = "directory"
			}
			sz, mt = fi.Size(), fi.ModTime().UnixMilli()
		} else if e.IsDir() {
			t = "directory"
		}
		out = append(out, map[string]any{"name": e.Name(), "type": t, "bytes": sz, "mtime": mt})
	}
	sendJSON(w, 200, map[string]any{"entries": out})
}

func (a *appState) handleBackups(w http.ResponseWriter, wd string) {
	ents, err := os.ReadDir(filepath.Join(wd, ".editor-backups"))
	if err != nil {
		if !os.IsNotExist(err) {
			fileError(w, err)
			return
		}
		sendJSON(w, 200, map[string]any{"backups": []any{}})
		return
	}
	type bi struct {
		Name  string `json:"name"`
		Bytes int64  `json:"bytes"`
		Mtime int64  `json:"mtime"`
	}
	list := make([]bi, 0, len(ents))
	for _, e := range ents {
		if !e.IsDir() {
			if fi, err := e.Info(); err == nil {
				list = append(list, bi{e.Name(), fi.Size(), fi.ModTime().UnixMilli()})
			}
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Mtime > list[j].Mtime })
	sendJSON(w, 200, map[string]any{"backups": list})
}
