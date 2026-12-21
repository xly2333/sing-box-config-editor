package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

var appVersion = "v1.7.1"

type appState struct {
	mu              sync.RWMutex
	workDir         string
	explicitBoxRoot string
	webFS           fs.FS
}

func (a *appState) getWorkDir() string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.workDir
}

func (a *appState) setWorkDir(dir string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.workDir = dir
}

func resolveSafePath(workDir, rel string) (string, error) {
	rel = strings.TrimSpace(rel)
	if rel == "" {
		return "", errors.New("invalid relative path")
	}
	cleaned := strings.TrimLeft(strings.ReplaceAll(rel, "\\", "/"), "/")
	rootNorm, err := filepath.Abs(workDir)
	if err != nil {
		return "", err
	}
	full, err := filepath.Abs(filepath.Join(rootNorm, filepath.FromSlash(cleaned)))
	if err != nil {
		return "", err
	}
	sep := string(os.PathSeparator)
	if full != rootNorm && !strings.HasPrefix(full, rootNorm+sep) {
		return "", errors.New("path escapes working directory")
	}
	return full, nil
}

func isCandidateConfigName(name string) bool {
	if strings.HasPrefix(name, ".") {
		return false
	}
	low := strings.ToLower(name)
	if strings.HasSuffix(low, ".tmp.json") || strings.Contains(low, ".bak-") {
		return false
	}
	switch low {
	case "package.json", "package-lock.json", "tsconfig.json":
		return false
	}
	return strings.HasSuffix(low, ".json") || strings.HasSuffix(low, ".jsonc") || strings.HasPrefix(low, "config.json")
}

func listWorkspaceConfigFiles(workDir string) []string {
	seen := map[string]bool{}
	var out []string
	add := func(rel string) {
		if !seen[rel] {
			seen[rel] = true
			out = append(out, rel)
		}
	}
	if ents, err := os.ReadDir(workDir); err == nil {
		for _, e := range ents {
			if !e.IsDir() && isCandidateConfigName(e.Name()) {
				add(e.Name())
			}
		}
	}
	for _, sub := range []string{"configs", "confdir"} {
		if ents, err := os.ReadDir(filepath.Join(workDir, sub)); err == nil {
			for _, e := range ents {
				if !e.IsDir() && isCandidateConfigName(e.Name()) {
					add(sub + "/" + e.Name())
				}
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i] == "config.json" {
			return true
		}
		if out[j] == "config.json" {
			return false
		}
		return out[i] < out[j]
	})
	if len(out) == 0 {
		return []string{"config.json"}
	}
	return out
}

func sendJSON(w http.ResponseWriter, status int, v any) {
	b, _ := json.Marshal(v)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(status)
	_, _ = w.Write(b)
}

func readJSONBody(r *http.Request, dst any) error {
	defer r.Body.Close()
	b, err := io.ReadAll(io.LimitReader(r.Body, 16*1024*1024))
	if err != nil {
		return err
	}
	if len(bytes.TrimSpace(b)) == 0 {
		return nil
	}
	return json.Unmarshal(b, dst)
}

func pruneBackups(dir string, keep int) {
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) <= keep {
		return
	}
	type item struct {
		name  string
		mtime int64
	}
	var list []item
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		if fi, err := e.Info(); err == nil {
			list = append(list, item{e.Name(), fi.ModTime().UnixMilli()})
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].mtime > list[j].mtime })
	for _, old := range list[keep:] {
		_ = os.Remove(filepath.Join(dir, old.name))
	}
}

func readTailLines(filePath string, tailCount int) string {
	f, err := os.Open(filePath)
	if err != nil {
		return ""
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || fi.Size() == 0 {
		return ""
	}
	maxRead := fi.Size()
	if maxRead > 256*1024 {
		maxRead = 256 * 1024
	}
	if _, err := f.Seek(fi.Size()-maxRead, io.SeekStart); err != nil {
		return ""
	}
	buf := make([]byte, maxRead)
	n, _ := io.ReadFull(f, buf)
	text := strings.ReplaceAll(string(buf[:n]), "\r\n", "\n")
	lines := strings.Split(text, "\n")
	if len(lines) > tailCount {
		lines = lines[len(lines)-tailCount:]
	}
	return strings.Join(lines, "\n")
}

func normalizeLFBytes(data []byte) []byte {
	data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
	data = bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n"))
	data = bytes.ReplaceAll(data, []byte("\r"), []byte("\n"))
	return data
}

func atomicWritePreservingMeta(targetPath string, data []byte) error {
	data = normalizeLFBytes(data)
	own := captureFileOwnership(targetPath)
	if err := os.MkdirAll(filepath.Dir(targetPath), 0755); err != nil {
		return err
	}
	tmpPath := fmt.Sprintf("%s.write.%d.tmp", targetPath, time.Now().UnixNano())
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, own.mode)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	_ = f.Sync()
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	applyFileOwnership(tmpPath, own)
	if err := os.Rename(tmpPath, targetPath); err != nil {
		_ = os.Remove(targetPath)
		if err2 := os.Rename(tmpPath, targetPath); err2 != nil {
			_ = os.Remove(tmpPath)
			return err2
		}
	}
	applyFileOwnership(targetPath, own)
	return nil
}

func init() {
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json; charset=utf-8")
	_ = mime.AddExtensionType(".svg", "image/svg+xml")
	_ = mime.AddExtensionType(".mjs", "application/javascript; charset=utf-8")
}
