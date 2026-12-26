package main

import (
	"bytes"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
)

var safeAppListRe = regexp.MustCompile(`^[A-Za-z0-9._: \t-]*$`)

func boxBool(s string) *bool {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "true", "1":
		v := true
		return &v
	case "false", "0":
		v := false
		return &v
	}
	return nil
}
func boxMode(s string) *int {
	s = strings.TrimSpace(s)
	if len(s) != 1 || s[0] < '0' || s[0] > '3' {
		return nil
	}
	return parseIntPtr(s)
}

func formatValidatedBox4Value(key string, val any) (string, error) {
	s := strings.TrimSpace(fmt.Sprint(val))
	switch key {
	case "PROXY_MODE":
		if n := boxMode(s); n != nil {
			return strconv.Itoa(*n), nil
		}
	case "PROXY_IPV6", "PERFORMANCE_MODE", "BLOCK_QUIC", "DNS_HIJACK_ENABLE", "APP_PROXY_ENABLE":
		if b := boxBool(s); b != nil {
			if *b {
				return "1", nil
			}
			return "0", nil
		}
	case "APP_PROXY_MODE":
		s = strings.ToLower(s)
		if s == "blacklist" || s == "whitelist" {
			return strconv.Quote(s), nil
		}
	case "BYPASS_APPS_LIST", "PROXY_APPS_LIST":
		if raw, ok := val.(string); ok && !strings.ContainsAny(raw, "\r\n") && safeAppListRe.MatchString(s) {
			return `"` + s + `"`, nil
		}
	}
	return "", fmt.Errorf("无效的 box4 设置: %s", key)
}

type boxFile struct {
	path, original, next string
	raw                  []byte
}
type boxSnapshot struct {
	files  []*boxFile
	values map[string]string
	source map[string]*boxFile
}

func readBoxSnapshot(root string) (boxSnapshot, error) {
	s := boxSnapshot{values: map[string]string{}, source: map[string]*boxFile{}}
	for _, name := range []string{"scripts/tproxy.conf", "scripts/box.config", "settings.ini"} {
		path, err := resolveSafeFilePath(root, name)
		if err != nil {
			return s, err
		}
		b, err := readTextFile(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return s, err
		}
		txt := string(normalizeLFBytes(b))
		entries, err := scanAssignments(txt)
		if err != nil {
			return s, fmt.Errorf("%s: %w", name, err)
		}
		f := &boxFile{path: path, original: txt, next: txt, raw: b}
		s.files = append(s.files, f)
		for _, a := range entries {
			if owner := s.source[a.key]; owner == nil || owner == f {
				s.values[a.key] = a.value()
				s.source[a.key] = f
			}
		}
	}
	return s, nil
}
func (s boxSnapshot) bypass() string {
	var parts []string
	for _, k := range []string{"BYPASS_IPv4_LIST", "BYPASS_IPV4", "intranet"} {
		if v := s.values[k]; v != "" {
			parts = append(parts, v)
		}
	}
	return strings.Join(parts, " ")
}
func (s boxSnapshot) apply(patch map[string]string) error {
	keys := make([]string, 0, len(patch))
	for k := range patch {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, key := range keys {
		v := patch[key]
		if key == "PROXY_IPV6" && s.source[key] == nil && s.source["ipv6"] != nil {
			key = "ipv6"
		}
		if key == "APP_PROXY_MODE" && s.source["proxy_mode"] != nil {
			key = "proxy_mode"
		}
		f := s.source[key]
		if f == nil {
			f = s.files[0]
		} else {
			if old := s.values[key]; old == strings.Trim(v, "\"") {
				continue
			} else if b := boxBool(old); key != "PROXY_MODE" && b != nil && (v == "1" && *b || v == "0" && !*b) {
				continue
			}
		}
		next, err := patchAssignment(f.next, key, v)
		if err != nil {
			return err
		}
		kv := parseShellKV(next)
		if got, ok := kv[key]; !ok || got != strings.Trim(v, "\"") {
			return fmt.Errorf("%s 改写复核失败", key)
		}
		f.next = next
	}
	return nil
}

func (a *appState) replaceBoxFiles(changed []*boxFile) (bool, error) {
	for i, f := range changed {
		if err := atomicWritePreservingMeta(f.path, []byte(f.next)); err != nil {
			for j := i - 1; j >= 0; j-- {
				prev := changed[j]
				err = errors.Join(err, atomicWriteBytes(prev.path, prev.raw, false))
			}
			return i > 0, err
		}
		a.recordWrite(f.path)
	}
	return len(changed) > 0, nil
}

func (s boxSnapshot) commit(a *appState, wd, root string, toCore bool) (failure error) {
	script, on, off := detectProxyScript(root)
	if toCore && script == "" {
		return errors.New("缺少透明代理清理脚本，已中止切换")
	}
	var changed []*boxFile
	for _, f := range s.files {
		if f.next == f.original {
			continue
		}
		if len(f.next) > maxJSONBodyBytes {
			return errTooLarge
		}
		if b, err := readTextFile(f.path); err != nil || !bytes.Equal(b, f.raw) {
			return errors.New("box4 配置已变化或不可读，已中止写入")
		}
		changed = append(changed, f)
	}
	// Retain the recovery set after any replacement, even if rollback fails.
	var backups []string
	mutated := false
	defer func() {
		if failure != nil && !mutated {
			for _, name := range backups {
				path, err := resolveSafeFilePath(wd, ".editor-backups/"+name)
				if err == nil {
					err = os.Remove(path)
				}
				failure = errors.Join(failure, err)
			}
		}
	}()
	for _, f := range changed {
		name, err := backupExisting(wd, f.path, "box4_"+filepath.Base(f.path))
		if err != nil {
			return err
		}
		if name == nil {
			return errors.New("box4 配置已消失，已中止写入")
		}
		backups = append(backups, *name)
	}
	if toCore {
		if _, err := runShellScript(script, off); err != nil {
			return fmt.Errorf("清理透明代理失败，未切换 Core: %w", err)
		}
	}
	mutated, failure = a.replaceBoxFiles(changed)
	if failure != nil {
		if toCore && script != "" {
			_, err := runShellScript(script, on)
			failure = errors.Join(failure, err)
		}
		return failure
	}
	if len(backups) > 0 {
		pruneBackups(filepath.Join(wd, ".editor-backups"), 30, backups...)
	}
	return nil
}

func (a *appState) handleBox4Extra(w http.ResponseWriter, r *http.Request, wd string) {
	get := r.URL.Path == "/api/box4/extra"
	if get && r.Method != "GET" || !get && r.Method != "POST" {
		apiError(w, 405, errors.New("Method not allowed"))
		return
	}
	root := detectBoxRoot(wd, a.explicitBoxRoot)
	var s boxSnapshot
	var err error
	if runtime.GOOS != "windows" || a.explicitBoxRoot != "" {
		s, err = readBoxSnapshot(root)
	}
	if err != nil {
		apiError(w, 400, err)
		return
	}
	if len(s.files) == 0 {
		sendJSON(w, 200, map[string]any{"available": false, "ok": false, "error": "未检测到 box4 配置"})
		return
	}
	kv := s.values
	v4 := s.bypass()
	if get {
		var proxy6 *int
		if b := boxBool(firstNonEmpty(kv["PROXY_IPV6"], kv["ipv6"])); b != nil {
			n := 0
			if *b {
				n = 1
			}
			proxy6 = &n
		}
		sources := map[string]string{}
		for k, f := range s.source {
			sources[k] = f.path
		}
		view := map[string]any{
			"available": true, "tproxyConf": s.files[0].path, "sources": sources,
			"hasTailscaleCgnatIssue": hasCGNAT(v4), "bypassIpv4": v4,
			"appProxyMode":   firstNonEmpty(kv["proxy_mode"], kv["APP_PROXY_MODE"], "blacklist"),
			"bypassAppsList": kv["BYPASS_APPS_LIST"], "proxyAppsList": kv["PROXY_APPS_LIST"],
		}
		if proxy6 != nil {
			view["proxyIpv6"] = *proxy6
		}
		if mode := boxMode(kv["PROXY_MODE"]); mode != nil {
			view["proxyMode"] = *mode
		}
		for field, key := range map[string]string{"blockQuic": "BLOCK_QUIC", "perfMode": "PERFORMANCE_MODE", "appProxyEnable": "APP_PROXY_ENABLE"} {
			if flag := boxBool(kv[key]); flag != nil {
				view[field] = *flag
			}
		}
		sendJSON(w, 200, view)
		return
	}
	toCore := false
	msg := "已更新 box4 设置"
	if r.URL.Path == "/api/box4/fix-cgnat" {
		msg = "已放行 Tailscale 网段，无需修改"
		if hasCGNAT(v4) {
			for _, f := range s.files {
				f.next, err = rewriteBypass(f.original, func(key string) bool { return s.source[key] == f })
				if err != nil {
					apiError(w, 400, err)
					return
				}
			}
			msg = "已拆分 100.0.0.0/8 放行 Tailscale 网段"
		}
	} else {
		var body map[string]any
		if err := readJSONBody(r, &body); err != nil {
			apiError(w, 400, err)
			return
		}
		patch := map[string]string{}
		for k, val := range body {
			if k == "expectedWorkDir" {
				continue
			}
			v, err := formatValidatedBox4Value(k, val)
			if err != nil {
				apiError(w, 400, err)
				return
			}
			patch[k] = v
		}
		if err = s.apply(patch); err != nil {
			apiError(w, 400, err)
			return
		}
		toCore = patch["PROXY_MODE"] == "3" && kv["PROXY_MODE"] != "3"
	}
	if err = s.commit(a, wd, root, toCore); err != nil {
		apiError(w, 500, err)
		return
	}
	sendJSON(w, 200, map[string]any{"ok": true, "message": msg})
}
