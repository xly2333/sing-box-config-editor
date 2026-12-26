package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

var errTooLarge = errors.New("超过 16 MiB 大小限制")

func readLimited(path string) ([]byte, error) {
	if err := checkPathComponents(path); err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("不是普通文件: %s", path)
	}
	if info.Size() > maxJSONBodyBytes {
		return nil, errTooLarge
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if opened, err := f.Stat(); err != nil || !os.SameFile(info, opened) {
		return nil, errUnsafePath
	}
	b, err := io.ReadAll(io.LimitReader(f, maxJSONBodyBytes+1))
	if len(b) > maxJSONBodyBytes {
		return nil, errTooLarge
	}
	return b, err
}

func apiError(w http.ResponseWriter, status int, err error) {
	if errors.Is(err, errTooLarge) {
		status = http.StatusRequestEntityTooLarge
	} else if errors.Is(err, errUnsafePath) {
		status = http.StatusBadRequest
	}
	sendJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
}

func fileError(w http.ResponseWriter, err error) {
	status := 500
	if os.IsNotExist(err) {
		status = 404
	}
	apiError(w, status, err)
}

// Both metadata and data must be durable before the destination is replaced.
func atomicWritePreservingMeta(target string, data []byte) error {
	return atomicWrite(target, data, false)
}

func atomicWrite(target string, data []byte, createOnly bool) error {
	if len(data) > maxJSONBodyBytes {
		return errTooLarge
	}
	return atomicWriteBytes(target, normalizeLFBytes(data), createOnly)
}

// Rollback must bypass text normalization while preserving the same atomic replacement.
func atomicWriteBytes(target string, data []byte, createOnly bool) error {
	if len(data) > maxJSONBodyBytes {
		return errTooLarge
	}
	if err := checkPathComponents(target); err != nil {
		return err
	}
	info, err := os.Lstat(target)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	if info != nil && createOnly {
		return os.ErrExist
	}
	if info != nil && !info.Mode().IsRegular() {
		return errors.New("目标不是普通文件")
	}
	dir := filepath.Dir(target)
	if err = os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, "."+filepath.Base(target)+".write.*.tmp")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	_, err = f.Write(data)
	if err == nil && info != nil {
		err = applyFileOwnership(f, info)
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := checkPathComponents(target); err != nil {
		return err
	}
	if createOnly {
		// Publish the fully synced file without replacing a concurrent creator.
		return publishNewFile(tmp, target)
	}
	for i := 0; i < 3; i++ {
		if err = os.Rename(tmp, target); err == nil {
			return nil
		}
		if runtime.GOOS != "windows" {
			break
		}
		time.Sleep(40 * time.Millisecond)
	}
	return fmt.Errorf("atomic rename failed: %w", err)
}

// Callers hold svcMu from reading the previous revision through commit.
// Keep the exact original bytes, including any original line endings.
func backupExisting(wd, path, label string) (*string, error) {
	if err := checkPathComponents(path); err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("备份目标不是普通文件")
	}
	b, err := readLimited(path)
	if err != nil {
		return nil, fmt.Errorf("读取原文件失败: %w", err)
	}
	dir, err := resolveSafePath(wd, ".editor-backups")
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return nil, fmt.Errorf("创建备份目录失败: %w", err)
	}
	if fi, e := os.Lstat(dir); e != nil || !fi.IsDir() || linked(fi) {
		return nil, errors.New("备份目录无效")
	}
	base := strings.NewReplacer("/", "_", `\`, "_", ":", "_").Replace(label)
	for {
		name := base + "." + uniqueBackupStamp() + ".bak"
		dst := filepath.Join(dir, name)
		f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if os.IsExist(err) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("创建备份失败: %w", err)
		}
		if _, err = f.Write(b); err == nil {
			err = f.Sync()
		}
		if e := f.Close(); err == nil {
			err = e
		}
		if err != nil {
			os.Remove(dst)
			return nil, fmt.Errorf("写入备份失败: %w", err)
		}
		return &name, nil
	}
}

func saveWithBackup(wd, path, label string, data []byte) (*string, error) {
	rel, err := filepath.Rel(wd, path)
	if err != nil || !filepath.IsLocal(rel) || rel == "." {
		return nil, errUnsafePath
	}
	name, err := backupExisting(wd, path, label)
	if err != nil {
		return nil, err
	}
	if err = atomicWritePreservingMeta(path, data); err != nil {
		return nil, err
	}
	if name != nil {
		pruneBackups(filepath.Join(wd, ".editor-backups"), 30, *name)
	}
	return name, nil
}
