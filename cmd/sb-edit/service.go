package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type checkResult struct {
	OK      bool   `json:"ok"`
	Skipped bool   `json:"skipped,omitempty"`
	Output  string `json:"output"`
}

type serviceResult struct {
	OK      bool        `json:"ok"`
	Running *bool       `json:"running,omitempty"`
	Message string      `json:"message"`
	Cleanup *dnsCleanup `json:"cleanup,omitempty"`
}

const commandOutputLimit = 256 << 10

type commandOutput struct {
	buf       bytes.Buffer
	truncated bool
}

func (o *commandOutput) Write(b []byte) (int, error) {
	n := len(b)
	if left := commandOutputLimit - o.buf.Len(); n > left {
		o.truncated = true
		b = b[:left]
	}
	_, _ = o.buf.Write(b)
	return n, nil
}

func runCmdTimeout(timeout time.Duration, dir, name string, args ...string) (string, error) {
	return runCmdEnv(timeout, dir, nil, name, args...)
}

func runCmdEnv(timeout time.Duration, dir string, env []string, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	if env != nil {
		cmd.Env = append(os.Environ(), env...)
	}
	if dir != "" {
		cmd.Dir = dir
	}
	hideWindow(cmd)
	cmd.WaitDelay = 2 * time.Second
	var buf commandOutput
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	err := cmd.Run()
	out := strings.TrimSpace(buf.buf.String())
	if buf.truncated {
		out += "\n[输出超过 256 KiB，已截断]"
	}
	if errors.Is(err, exec.ErrWaitDelay) {
		err = fmt.Errorf("子进程退出后输出管道仍未关闭（等待 2 秒）: %w", err)
	} else if ctx.Err() != nil && err != nil {
		err = fmt.Errorf("命令超时: %w", ctx.Err())
	}
	if err != nil && (errors.Is(err, exec.ErrWaitDelay) || ctx.Err() != nil) {
		out = strings.TrimSpace(out + "\n" + err.Error())
	}
	return out, err
}

func findSingBoxBin(workDir, explicitBoxRoot string) string {
	exeName := "sing-box"
	if runtime.GOOS == "windows" {
		exeName = "sing-box.exe"
	}
	br := detectBoxRoot(workDir, explicitBoxRoot)
	var candidates []string
	if b4 := detectBox4(workDir, explicitBoxRoot); b4 != nil && validLeaf(b4.BinName) {
		bn := b4.BinName
		if runtime.GOOS == "windows" && !strings.HasSuffix(strings.ToLower(bn), ".exe") {
			bn += ".exe"
		}
		candidates = append(candidates, filepath.Join(br, "bin", bn), filepath.Join(workDir, bn))
	}
	candidates = append(candidates,
		filepath.Join(workDir, exeName),
		filepath.Join(br, "bin", exeName),
		filepath.Join(br, "bin", "sing-box"),
		"/data/adb/box/bin/sing-box",
	)
	if runtime.GOOS != "windows" {
		candidates = append(candidates,
			filepath.Join(br, "bin", "sing-box15"),
			filepath.Join(br, "bin", "sing-box14"),
			"/data/adb/box/bin/sing-box15",
			"/data/adb/box/bin/sing-box14",
		)
	}
	for _, c := range candidates {
		if bin, err := safeRegularFile(filepath.Dir(c), filepath.Base(c)); err == nil {
			return bin
		}
	}
	if p, err := exec.LookPath(exeName); err == nil && p != "" {
		return p
	}
	return ""
}

func getCoreVersion(bin string) string {
	if bin == "" {
		return ""
	}
	out, err := runCmdTimeout(5*time.Second, "", bin, "version")
	if err != nil {
		return ""
	}
	lines := strings.Split(strings.ReplaceAll(out, "\r\n", "\n"), "\n")
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if strings.HasPrefix(t, "sing-box version") {
			return t
		}
	}
	if len(lines) > 0 {
		return strings.TrimSpace(lines[0])
	}
	return ""
}

func runSingBoxCheck(workDir, explicitBoxRoot, content string) checkResult {
	if err := checkPathComponents(workDir); err != nil {
		return checkResult{Output: err.Error()}
	}
	bin := findSingBoxBin(workDir, explicitBoxRoot)
	if bin == "" {
		return checkResult{OK: false, Skipped: true, Output: "未找到 sing-box 可执行文件，跳过内核预检。"}
	}
	f, err := os.CreateTemp(workDir, ".config.check.*.tmp.json")
	if err != nil {
		return checkResult{OK: false, Output: "写入临时预检文件失败: " + err.Error()}
	}
	tmpPath := f.Name()
	defer os.Remove(tmpPath)
	if _, err := f.Write(normalizeLFBytes([]byte(content))); err != nil {
		_ = f.Close()
		return checkResult{OK: false, Output: "写入临时预检文件失败: " + err.Error()}
	}
	if err := f.Close(); err != nil {
		return checkResult{Output: err.Error()}
	}

	out, err := runCmdTimeout(15*time.Second, workDir, bin, "check", "-D", workDir, "-c", tmpPath, "--disable-color")
	if err != nil {
		if out == "" {
			out = err.Error()
		}
		return checkResult{OK: false, Output: out}
	}
	if out == "" {
		out = "sing-box check 通过（0 错误）"
	}
	return checkResult{OK: true, Output: out}
}

func checkDiskConfigBeforeStart(workDir, explicitBoxRoot, configFile string) *checkResult {
	rel := strings.TrimSpace(configFile)
	if rel == "" {
		rel = "config.json"
	}
	cfgPath, err := resolveSafeFilePath(workDir, rel)
	if err != nil {
		return &checkResult{OK: false, Output: err.Error()}
	}
	b, err := readLimited(cfgPath)
	if err != nil {
		return &checkResult{Output: "目标配置不可读: " + err.Error()}
	}
	if err := validateConfig(b); err != nil {
		return &checkResult{Output: err.Error()}
	}
	r := runSingBoxCheck(workDir, explicitBoxRoot, string(b))
	return &r
}
