package main

import (
	"errors"
	"net/netip"
	"path/filepath"
	"strings"
	"time"

	sbedit "github.com/xly2333/sing-box-config-editor"
)

type dnsCleanup struct {
	Mode        string `json:"mode"`
	NRPTCleaned bool   `json:"nrptCleaned"`
	DNSFlushed  bool   `json:"dnsFlushed"`
}

type windowsStopOps struct {
	stop    func(string, string, string) error
	scan    func(string, string, string) ([]coreProcess, bool, error)
	cleanup func(string, []string) error
	flush   func(string) error
}

func cleanNRPT(wd string, env []string) error {
	_, err := runCmdEnv(12*time.Second, wd, env, "powershell.exe",
		"-NoProfile", "-NonInteractive", "-Command", sbedit.RecoverNRPT)
	return err
}

func flushDNS(wd string) error {
	_, err := runCmdTimeout(5*time.Second, wd, "ipconfig.exe", "/flushdns")
	return err
}

func stopAndCleanup(wd, br, target string, recoverLegacy bool, ops windowsStopOps) serviceResult {
	state := &dnsCleanup{Mode: "skipped"}
	result := serviceResult{Cleanup: state}
	if err := ops.stop(wd, br, target); err != nil {
		result.Message = "停止失败，未更改 DNS: " + err.Error()
		return result
	}
	// Check every config, not just the stopped one. A failed scan is not evidence of exit.
	remaining, _, err := ops.scan(wd, br, "")
	if err != nil {
		result.Message = "无法确认工作区内核已退出，未更改 DNS: " + err.Error()
		return result
	}
	running := len(remaining) != 0
	result.Running = &running
	if running {
		result.Message = "工作区仍有内核运行，已保留 DNS 规则"
		return result
	}
	state.Mode = "exact"
	var prefixes string
	if recoverLegacy {
		prefixes = tunPrefixes(wd, target)
	}
	if prefixes != "" {
		state.Mode = "exact-and-legacy"
	}
	cleanup := ops.cleanup(wd, nrptEnv(wd, prefixes))
	flush := ops.flush(wd)
	state.NRPTCleaned, state.DNSFlushed = cleanup == nil, flush == nil
	if err := errors.Join(cleanup, flush); err != nil {
		result.Message = "内核已停止，NRPT 清理或 DNS 刷新失败: " + err.Error()
		return result
	}
	result.OK = true
	result.Message = "当前工作区内核已停止，已清理所属 NRPT 规则并刷新 DNS"
	return result
}

func nrptEnv(wd, prefixes string) []string {
	// An explicitly empty value overrides any inherited prefixes on ordinary stop.
	return []string{"SB_EDIT_DIR=" + filepath.Clean(wd), "SB_EDIT_TUN=" + prefixes}
}

// An unavailable or malformed config never authorizes legacy cleanup.
func tunPrefixes(wd, configFile string) string {
	file, err := safeRegularFile(wd, configFile)
	if err != nil {
		return ""
	}
	data, err := readLimited(file)
	var cfg map[string]any
	if err != nil || decodeJSONC(data, &cfg) != nil {
		return ""
	}
	inbounds, _ := cfg["inbounds"].([]any)
	var prefixes []string
	for _, raw := range inbounds {
		in, _ := raw.(map[string]any)
		if in["type"] != "tun" {
			continue
		}
		for _, key := range []string{"address", "inet4_address", "inet6_address"} {
			values, ok := in[key].([]any)
			if !ok {
				values = []any{in[key]}
			}
			for _, v := range values {
				s, _ := v.(string)
				p, err := netip.ParsePrefix(s)
				if err != nil || p.Bits() == 0 || p.Addr().Is4In6() ||
					(key == "inet4_address" && !p.Addr().Is4()) || (key == "inet6_address" && !p.Addr().Is6()) {
					continue
				}
				prefixes = append(prefixes, p.String())
				if len(prefixes) > 256 {
					return "" // Bound the environment block and PowerShell work.
				}
			}
		}
	}
	return strings.Join(prefixes, ",")
}
