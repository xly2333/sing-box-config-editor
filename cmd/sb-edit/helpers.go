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
	"unicode/utf8"
)

var appVersion = "v1.8.1"

type appState struct {
	mu              sync.RWMutex
	workDirEpoch    uint64
	svcMu           sync.Mutex
	fetches         map[string]*cacheReservation
	fileVersions    map[string]uint64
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
	a.workDirEpoch++
}

func (a *appState) isLoopbackListen() bool {
	h := strings.ToLower(strings.Trim(strings.TrimSpace(a.listenHost), "[]"))
	return h == "" || h == "127.0.0.1" || h == "localhost" || h == "::1"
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
	if samePath(full, rootNorm) {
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
	out := []string{}
	for _, sub := range []string{".", "configs", "confdir"} {
		if ents, err := safeEntries(workDir, sub); err == nil {
			for _, e := range ents {
				if e.Mode().IsRegular() && isCandidateConfigName(e.Name()) {
					out = append(out, filepath.ToSlash(filepath.Join(sub, e.Name())))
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
		if _, err := resolveSafeFilePath(workDir, "config.json"); err == nil {
			return []string{"config.json"}
		}
	}
	return out
}

// Bind error paths (including body decoding failures) to the same snapshot as successes.
type workspaceResponse struct {
	http.ResponseWriter
	dir string
}

func securityHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
}

func sendJSON(w http.ResponseWriter, status int, v any) {
	if data, ok := v.(map[string]any); ok {
		if status >= 400 {
			data["ok"] = false
		}
		if scoped, ok := w.(*workspaceResponse); ok {
			data["workDir"] = scoped.dir
		}
	}
	b, _ := json.Marshal(v)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	securityHeaders(w)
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
	if !utf8.Valid(b) || !validSurrogates(b) {
		return nil, errInvalidUnicode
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

func pruneBackups(dir string, keep int, pinned ...string) {
	entries, err := safeEntries(dir, ".")
	if err != nil || len(entries) <= keep {
		return
	}
	type item struct {
		name  string
		mtime int64
	}
	var list []item
	protected := make(map[string]bool, len(pinned))
	for _, name := range pinned {
		protected[name] = true
	}
	for _, e := range entries {
		if !e.Mode().IsRegular() || !strings.HasSuffix(e.Name(), ".bak") {
			continue
		}
		if protected[e.Name()] {
			keep--
			continue
		}
		list = append(list, item{e.Name(), e.ModTime().UnixNano()})
	}
	keep = max(0, keep)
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
	if err := checkPathComponents(filePath); err != nil {
		return ""
	}
	before, err := os.Lstat(filePath)
	if err != nil || !before.Mode().IsRegular() || linked(before) {
		return ""
	}
	f, err := os.Open(filePath)
	if err != nil {
		return ""
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !os.SameFile(before, fi) || fi.Size() == 0 {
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
