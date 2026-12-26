package main

import (
	"errors"
	"net/http"
	"os"
	"sort"
	"unicode/utf8"
)

func readTextFile(path string) ([]byte, error) {
	b, err := readLimited(path)
	if err == nil && !utf8.Valid(b) {
		return nil, errInvalidUnicode
	}
	return b, err
}

func readWorkspaceText(path string) ([]byte, error) {
	b, err := readTextFile(path)
	if err == nil {
		err = checkFileUnicode(path, b)
	}
	return b, err
}

func readFileError(w http.ResponseWriter, wd, rel string, err error) {
	status := http.StatusInternalServerError
	switch {
	case os.IsNotExist(err):
		status = http.StatusNotFound
	case errors.Is(err, errTooLarge):
		status = http.StatusRequestEntityTooLarge
	case errors.Is(err, errInvalidUnicode):
		status = http.StatusUnprocessableEntity
	}
	sendJSON(w, status, map[string]any{"workDir": wd, "rel": rel, "error": err.Error()})
}

func (a *appState) handleReadFile(w http.ResponseWriter, r *http.Request, wd string) {
	rel := r.URL.Query().Get("rel")
	full, err := resolveSafeFilePath(wd, rel)
	if err != nil {
		sendJSON(w, 400, map[string]any{"workDir": wd, "error": err.Error()})
		return
	}
	fi, err := os.Lstat(full)
	if err != nil {
		readFileError(w, wd, rel, err)
		return
	}
	if fi.IsDir() {
		sendJSON(w, 400, map[string]any{"workDir": wd, "error": "目标路径是目录而非文件: " + rel})
		return
	}
	b, err := readWorkspaceText(full)
	if err != nil {
		readFileError(w, wd, rel, err)
		return
	}
	sendJSON(w, 200, map[string]any{
		"workDir": wd, "rel": rel, "content": string(b), "bytes": fi.Size(), "mtime": fi.ModTime().UnixMilli(),
	})
}

func (a *appState) handleListDir(w http.ResponseWriter, r *http.Request, wd string) {
	rel := firstNonEmpty(r.URL.Query().Get("rel"), ".")
	target, err := resolveSafePath(wd, rel)
	if err != nil {
		apiError(w, 400, err)
		return
	}
	info, err := os.Lstat(target)
	if err != nil {
		fileError(w, err)
		return
	}
	if !info.IsDir() {
		sendJSON(w, 400, map[string]any{"ok": false, "error": "目标不是目录"})
		return
	}
	ents, err := safeEntries(wd, rel)
	if err != nil {
		fileError(w, err)
		return
	}
	out := make([]map[string]any, 0, len(ents))
	for _, e := range ents {
		t := "file"
		if e.IsDir() {
			t = "directory"
		}
		out = append(out, map[string]any{"name": e.Name(), "type": t, "bytes": e.Size(), "mtime": e.ModTime().UnixMilli()})
	}
	sendJSON(w, 200, map[string]any{"entries": out})
}

func (a *appState) handleBackups(w http.ResponseWriter, wd string) {
	ents, err := safeEntries(wd, ".editor-backups")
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
		if e.Mode().IsRegular() {
			list = append(list, bi{e.Name(), e.Size(), e.ModTime().UnixMilli()})
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Mtime > list[j].Mtime })
	sendJSON(w, 200, map[string]any{"backups": list})
}
