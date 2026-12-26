package main

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

var errUnsafePath = errors.New("路径不在工作目录内或包含链接、重解析点")

func validLeaf(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\\:\x00")
}

func linked(info os.FileInfo) bool {
	return info.Mode()&os.ModeSymlink != 0 || isReparsePoint(info)
}

// Inspect even the workspace ancestors. A missing suffix may be created later,
// but the last existing ancestor must resolve to itself, including on Windows.
func checkPathComponents(path string) error {
	full, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	sep := string(filepath.Separator)
	base := filepath.VolumeName(full) + sep
	existing := base
	for _, piece := range strings.Split(strings.TrimPrefix(full, base), sep) {
		next := filepath.Join(existing, piece)
		fi, err := os.Lstat(next)
		if os.IsNotExist(err) {
			break
		}
		if err != nil {
			return err
		}
		if linked(fi) {
			return errUnsafePath
		}
		existing = next
	}
	canonical, err := filepath.EvalSymlinks(existing)
	if err != nil {
		return err
	}
	if !samePath(existing, canonical) {
		return errUnsafePath
	}
	return nil
}

func resolveSafePath(workDir, rel string) (string, error) {
	// A listed file's leading spaces are part of its identity.
	rel = strings.ReplaceAll(rel, `\`, "/")
	if strings.TrimSpace(rel) == "" || strings.HasPrefix(rel, "/") || strings.ContainsAny(rel, ":\x00") ||
		filepath.VolumeName(rel) != "" || filepath.IsAbs(rel) || !filepath.IsLocal(filepath.FromSlash(rel)) {
		return "", errUnsafePath
	}
	if runtime.GOOS == "windows" {
		for _, piece := range strings.Split(rel, "/") {
			if piece != "." && piece != ".." && strings.TrimRight(piece, " .") != piece {
				return "", errUnsafePath
			}
		}
	}
	root, err := filepath.Abs(workDir)
	if err != nil {
		return "", err
	}
	// Join cleans "dir/.." before any Lstat. Check the discarded prefix too,
	// retaining compatibility with local paths such as "source/../config.json".
	if strings.Contains(rel, "..") {
		prefix := root
		for _, part := range strings.Split(rel, "/") {
			if part == ".." {
				if err := checkPathComponents(prefix); err != nil {
					return "", err
				}
			}
			prefix = filepath.Join(prefix, part)
		}
	}
	full := filepath.Join(root, filepath.FromSlash(rel))
	if local, err := filepath.Rel(root, full); err != nil || !filepath.IsLocal(local) {
		return "", errUnsafePath
	}
	if err := checkPathComponents(full); err != nil {
		return "", err
	}
	return full, nil
}

// DirEntry.Info reports link metadata without following it. Never stat through
// a listing entry to determine the target's type, size or modification time.
func safeEntries(root, rel string) ([]os.FileInfo, error) {
	dir, err := resolveSafePath(root, rel)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || linked(info) {
		return nil, errors.New("列表路径不是普通目录")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	out := make([]os.FileInfo, 0, len(entries))
	for _, entry := range entries {
		if info, err := entry.Info(); err == nil && !linked(info) && validLeaf(entry.Name()) {
			out = append(out, info)
		}
	}
	return out, nil
}

func safeRegularFile(root, rel string) (string, error) {
	path, err := resolveSafeFilePath(root, rel)
	if err != nil {
		return "", err
	}
	fi, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	if !fi.Mode().IsRegular() || linked(fi) {
		return "", errUnsafePath
	}
	return path, nil
}
