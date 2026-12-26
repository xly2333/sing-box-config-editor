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
	"sync/atomic"
	"time"
)

var appVersion = "v1.8.0"

type appState struct {
	mu              sync.RWMutex
	fetches         map[string]*http.Request
	svcMu           sync.Mutex
	workDir         string
	explicitBoxRoot string
	listenHost      string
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

func (a *appState) isLoopbackListen() bool {
	h := strings.ToLower(strings.Trim(strings.TrimSpace(a.listenHost), "[]"))
	return h == "" || h == "127.0.0.1" || h == "localhost" || h == "::1"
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
	prefix := rootNorm
	if !strings.HasSuffix(prefix, sep) {
		prefix += sep
	}
	if full != rootNorm && !strings.HasPrefix(full, prefix) {
		return "", errors.New("path escapes working directory")
	}
	return full, nil
}

func resolveSafeFilePath(workDir, rel string) (string, error) {
	full, err := resolveSafePath(workDir, rel)
	if err != nil {
		return "", err
	}
	rootNorm, err := filepath.Abs(workDir)
	if err != nil {
		return "", err
	}
	if full == rootNorm {
		return "", errors.New("path points to working directory itself")
	}
	return full, nil
}

func isCandidateConfigName(name string) bool {
	if strings.HasPrefix(name, ".") {
		return false
	}
	low := strings.ToLower(name)
	if strings.HasSuffix(low, ".tmp.json") || strings.HasSuffix(low, ".bak") || strings.Contains(low, ".bak-") {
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
	if data, ok := v.(map[string]any); ok && status >= 400 {
		data["ok"] = false
	}
	b, _ := json.Marshal(v)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(status)
	_, _ = w.Write(b)
}

const maxJSONBodyBytes = 16 * 1024 * 1024

func requestBytes(r *http.Request) ([]byte, error) {
	defer r.Body.Close()
	b, err := io.ReadAll(io.LimitReader(r.Body, maxJSONBodyBytes+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxJSONBodyBytes {
		return nil, errTooLarge
	}
	if len(bytes.TrimSpace(b)) == 0 {
		return []byte("{}"), nil
	}
	return b, nil
}

type jsonPayload struct {
	io.ReadCloser
	raw []byte
}

func readJSONBody(r *http.Request, dst any) error {
	if payload, ok := r.Body.(*jsonPayload); ok {
		return json.Unmarshal(payload.raw, dst)
	}
	b, err := requestBytes(r)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, dst)
}

var backupSeq atomic.Uint64

func uniqueBackupStamp() string {
	return fmt.Sprintf("%s-%012d", time.Now().Format("20060102-150405.000"), backupSeq.Add(1))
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
		if !e.Type().IsRegular() || !strings.HasSuffix(e.Name(), ".bak") {
			continue
		}
		if fi, err := e.Info(); err == nil {
			list = append(list, item{e.Name(), fi.ModTime().UnixNano()})
		}
	}
	if len(list) <= keep {
		return
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].mtime == list[j].mtime {
			return list[i].name > list[j].name
		}
		return list[i].mtime > list[j].mtime
	})
	for _, old := range list[keep:] {
		_ = os.Remove(filepath.Join(dir, old.name))
	}
}

func readTailLines(filePath string, tailCount int) string {
	if tailCount <= 0 {
		tailCount = 150
	}
	if fi, err := os.Stat(filePath); err != nil || !fi.Mode().IsRegular() {
		return ""
	}
	f, err := os.Open(filePath)
	if err != nil {
		return ""
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || fi.IsDir() || fi.Size() == 0 {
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
	lines := strings.Split(strings.TrimSuffix(text, "\n"), "\n")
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

func init() {
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json; charset=utf-8")
	_ = mime.AddExtensionType(".svg", "image/svg+xml")
	_ = mime.AddExtensionType(".mjs", "application/javascript; charset=utf-8")
}
