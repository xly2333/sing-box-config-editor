package main

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

var errCacheConflict = errors.New("订阅缓存与受保护的配置或本地规则集冲突")
var errSuperseded = errors.New("存在更新的订阅请求，已放弃旧响应")

func cacheKey(path string) string {
	path = filepath.Clean(path)
	if runtime.GOOS == "windows" {
		return strings.ToLower(path)
	}
	return path
}

func protectedCache(wd, full string) error {
	rel, err := filepath.Rel(wd, full)
	if err != nil || !filepath.IsLocal(rel) {
		return errCacheConflict
	}
	slash := strings.ToLower(filepath.ToSlash(rel))
	dir := filepath.ToSlash(filepath.Dir(slash))
	if strings.HasPrefix(slash, ".") || ((dir == "." || dir == "configs" || dir == "confdir") && isCandidateConfigName(filepath.Base(slash))) {
		return errCacheConflict
	}
	// A symlink in a parent component can redirect even a not-yet-existing snapshot.
	path := wd
	for _, piece := range strings.Split(filepath.ToSlash(rel), "/") {
		if runtime.GOOS == "windows" && (strings.TrimRight(piece, " .") != piece || strings.Contains(piece, ":")) {
			return errCacheConflict
		}
		path = filepath.Join(path, piece)
		fi, e := os.Lstat(path)
		if os.IsNotExist(e) {
			break
		}
		if e != nil {
			return e
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return errCacheConflict
		}
	}
	for _, name := range listWorkspaceConfigFiles(wd) {
		cfg := filepath.Join(wd, name)
		if sameFile(cfg, full) {
			return errCacheConflict
		}
		b, err := readLimited(cfg)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		var doc struct {
			Route struct {
				Rules []struct {
					Path string
					Tag  any
				} `json:"rule_set"`
			}
		}
		if err = decodeJSONC(b, &doc); err != nil {
			if name == "config.json" || strings.Contains(string(b), "rule_set") {
				return fmt.Errorf("%w，无法核对 %s", errCacheConflict, name)
			}
			continue
		}
		for _, rule := range doc.Route.Rules {
			if rule.Path == "" {
				continue
			}
			tags, ok := rule.Tag.([]any)
			if !ok || len(tags) == 0 || !strings.Contains(rule.Path, "{tag}") {
				tags = []any{rule.Tag}
			}
			for _, tag := range tags {
				t, _ := tag.(string)
				p := strings.ReplaceAll(rule.Path, "{tag}", t)
				p = filepath.FromSlash(strings.ReplaceAll(strings.TrimSpace(p), `\`, "/"))
				if !filepath.IsAbs(p) {
					p = filepath.Join(wd, p)
				}
				if sameFile(p, full) {
					return errCacheConflict
				}
			}
		}
	}
	return nil
}

// The per-target entry is a generation token. Only registration and commit hold
// the write lock. Network I/O never blocks unrelated saves or service requests.
func (a *appState) reserveCache(wd, path string, r *http.Request) error {
	a.svcMu.Lock()
	defer a.svcMu.Unlock()
	if !samePath(a.getWorkDir(), wd) {
		return errors.New("workDir mismatch")
	}
	if err := protectedCache(wd, path); err != nil {
		return err
	}
	if a.fetches == nil {
		a.fetches = map[string]*http.Request{}
	}
	a.fetches[cacheKey(path)] = r
	return nil
}
func (a *appState) finishCache(wd, path string, r *http.Request, data []byte) error {
	a.svcMu.Lock()
	defer a.svcMu.Unlock()
	key := cacheKey(path)
	if a.fetches[key] != r {
		return errSuperseded
	}
	delete(a.fetches, key)
	if data == nil {
		return nil
	}
	if !samePath(a.getWorkDir(), wd) {
		return errors.New("workDir mismatch")
	}
	if err := protectedCache(wd, path); err != nil {
		return err
	}
	rel, err := filepath.Rel(wd, path)
	if err != nil {
		return err
	}
	_, err = saveWithBackup(wd, path, rel, data)
	return err
}
func cacheError(w http.ResponseWriter, err error) {
	status := 500
	if errors.Is(err, errSuperseded) || errors.Is(err, errCacheConflict) || err.Error() == "workDir mismatch" {
		status = 409
	}
	apiError(w, status, err)
}
