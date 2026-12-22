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
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

var appVersion = "v1.7.3"

type appState struct {
	mu              sync.RWMutex
	box4Mu          sync.Mutex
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

func readJSONBody(r *http.Request, dst any) error {
	defer r.Body.Close()
	b, err := io.ReadAll(io.LimitReader(r.Body, maxJSONBodyBytes+1))
	if err != nil {
		return err
	}
	if len(b) > maxJSONBodyBytes {
		return errors.New("request payload too large (>16MB)")
	}
	if len(bytes.TrimSpace(b)) == 0 {
		return nil
	}
	return json.Unmarshal(b, dst)
}

func uniqueBackupStamp() string {
	return time.Now().Format("20060102-150405.000")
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
	if len(list) <= keep {
		return
	}
	sort.Slice(list, func(i, j int) bool { return list[i].mtime > list[j].mtime })
	for _, old := range list[keep:] {
		_ = os.Remove(filepath.Join(dir, old.name))
	}
}

func readTailLines(filePath string, tailCount int) string {
	if tailCount <= 0 {
		tailCount = 150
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
	dir := filepath.Dir(targetPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, "."+filepath.Base(targetPath)+".write.*.tmp")
	if err != nil {
		return err
	}
	tmpPath := f.Name()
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
	var renameErr error
	for attempt := 0; attempt < 3; attempt++ {
		renameErr = os.Rename(tmpPath, targetPath)
		if renameErr == nil {
			break
		}
		if runtime.GOOS != "windows" {
			break
		}
		time.Sleep(40 * time.Millisecond)
	}
	if renameErr != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("atomic rename failed: %w", renameErr)
	}
	applyFileOwnership(targetPath, own)
	return nil
}

func init() {
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json; charset=utf-8")
	_ = mime.AddExtensionType(".svg", "image/svg+xml")
	_ = mime.AddExtensionType(".mjs", "application/javascript; charset=utf-8")
}
