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
var errSuperseded = errors.New("工作区、目标文件或订阅请求已变化，已放弃旧响应")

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
	if path, err := resolveSafeFilePath(wd, rel); err != nil || !samePath(path, full) {
		return errCacheConflict
	}
	for _, name := range listWorkspaceConfigFiles(wd) {
		cfg, err := resolveSafeFilePath(wd, name)
		if err != nil {
			return err
		}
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

// All target versions and reservations are accessed under svcMu. A distinct
// pointer identifies the latest fetch even when its epoch and version match.
type cacheReservation struct {
	epoch, version uint64
}

func (a *appState) recordWrite(path string) {
	if a.fileVersions == nil {
		a.fileVersions = make(map[string]uint64)
	}
	a.fileVersions[cacheKey(path)]++
}

func (a *appState) reserveCache(wd, path string) (*cacheReservation, error) {
	a.svcMu.Lock()
	defer a.svcMu.Unlock()
	a.mu.RLock()
	defer a.mu.RUnlock()
	if !samePath(a.workDir, wd) {
		return nil, errSuperseded
	}
	if err := protectedCache(wd, path); err != nil {
		return nil, err
	}
	if a.fetches == nil {
		a.fetches = make(map[string]*cacheReservation)
	}
	key := cacheKey(path)
	r := &cacheReservation{a.workDirEpoch, a.fileVersions[key]}
	a.fetches[key] = r
	return r, nil
}

func (a *appState) finishCache(wd, path string, r *cacheReservation, data []byte) error {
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
	a.mu.RLock()
	defer a.mu.RUnlock()
	if a.workDirEpoch != r.epoch || a.fileVersions[key] != r.version || !samePath(a.workDir, wd) {
		return errSuperseded
	}
	if err := protectedCache(wd, path); err != nil {
		return err
	}
	rel, err := filepath.Rel(wd, path)
	if err != nil {
		return err
	}
	_, err = saveWithBackup(wd, path, rel, data)
	if err == nil {
		a.recordWrite(path)
	}
	return err
}

func cacheError(w http.ResponseWriter, err error) {
	status := 500
	if errors.Is(err, errSuperseded) {
		sendJSON(w, 409, map[string]any{"code": "STALE_WRITE", "error": err.Error()})
		return
	}
	if errors.Is(err, errCacheConflict) {
		status = 409
	}
	apiError(w, status, err)
}
