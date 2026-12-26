package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	sbedit "github.com/xly2333/sing-box-config-editor"
)

func TestRecoveryNRPTOwnership(t *testing.T) {
	fixture := func(name string) string {
		data, err := os.ReadFile(filepath.Join("..", "..", "server", "test", name))
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	script := fixture("nrpt-fixture.ps1") + "\n" + sbedit.RecoverNRPT
	dir := t.TempDir()
	for _, tc := range []struct{ config, want string }{
		{fixture("nrpt-config.jsonc"), "exact dual v4 v6"},
		{"{}", "exact"},
		{fixture("nrpt-config.jsonc") + "!", "exact"},
	} {
		if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte(tc.config), 0600); err != nil {
			t.Fatal(err)
		}
		out, err := runCmdEnv(12*time.Second, dir, nrptEnv(dir, tunPrefixes(dir, "config.json")), "powershell.exe",
			"-NoProfile", "-NonInteractive", "-Command", script)
		if err != nil || strings.Join(strings.Fields(out), " ") != tc.want {
			t.Fatalf("unexpected cleanup %q (want %q), error %v", out, tc.want, err)
		}
	}
}

func TestNRPTStopAndSelectedConfig(t *testing.T) {
	wd := t.TempDir()
	const alt = "configs/selected.jsonc"
	fixture(t, wd, "config.json", `{"inbounds":[{"type":"tun","address":"10.8.0.1/30"}]}`)
	fixture(t, wd, alt, `{/* selected */"inbounds":[{"type":"tun","inet4_address":"172.19.0.1/30"},],}`)
	script := contents(t, "../../server/test/nrpt-fixture.ps1") + "\n" + sbedit.RecoverNRPT
	t.Setenv("SB_EDIT_TUN", "172.19.0.1/30")
	for _, tc := range []struct {
		recover       bool
		mode, removed string
	}{
		{false, "exact", "exact"},
		{true, "exact-and-legacy", "exact v4"},
	} {
		var order []string
		ops := windowsStopOps{
			stop: func(dir, br, config string) error {
				if config != alt || dir != wd {
					t.Fatal("wrong stop target")
				}
				order = append(order, "stop")
				return nil
			},
			scan: func(dir, br, config string) ([]coreProcess, bool, error) {
				if config != "" || dir != wd {
					t.Fatal("did not scan all workspace configs")
				}
				order = append(order, "scan")
				return nil, true, nil
			},
			cleanup: func(dir string, env []string) error {
				order = append(order, "cleanup")
				out, err := runCmdEnv(12*time.Second, dir, env, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
				if err != nil || strings.Join(strings.Fields(out), " ") != tc.removed {
					t.Fatalf("incorrect NRPT selection for %s: %v", tc.mode, err)
				}
				return err
			},
			flush: func(dir string) error { order = append(order, "flush"); return nil },
		}
		res := stopAndCleanup(wd, "", alt, tc.recover, ops)
		if !res.OK || res.Running == nil || *res.Running || res.Cleanup == nil || res.Cleanup.Mode != tc.mode ||
			!res.Cleanup.NRPTCleaned || !res.Cleanup.DNSFlushed || strings.Join(order, ",") != "stop,scan,cleanup,flush" {
			t.Fatalf("bad cleanup result for %s", tc.mode)
		}
	}
	if tunPrefixes(wd, "../outside_dir_probe") != "" || tunPrefixes(wd, "missing.json") != "" {
		t.Fatal("invalid target authorized migration")
	}
}

func TestNRPTRequiresConfirmedExit(t *testing.T) {
	wd := t.TempDir()
	fixture(t, wd, "other.json", `{"inbounds":[{"type":"tun","address":"172.19.0.1/30"}]}`)
	for _, failure := range []string{"stop", "scan", "remaining", "cleanup", "flush"} {
		for _, recoverLegacy := range []bool{false, true} {
			injected := func(step string) error {
				if failure == step {
					return errors.New("fixture failure")
				}
				return nil
			}
			var scanned, cleaned, flushed bool
			ops := windowsStopOps{
				stop: func(string, string, string) error { return injected("stop") },
				scan: func(string, string, string) ([]coreProcess, bool, error) {
					scanned = true
					if failure == "remaining" {
						return []coreProcess{{pid: 1}}, false, nil
					}
					return nil, false, injected("scan")
				},
				cleanup: func(string, []string) error { cleaned = true; return injected("cleanup") },
				flush:   func(string) error { flushed = true; return injected("flush") },
			}
			res := stopAndCleanup(wd, "", "other.json", recoverLegacy, ops)
			run := failure == "cleanup" || failure == "flush"
			if res.OK || res.Cleanup == nil || scanned != (failure != "stop") || cleaned != run || flushed != run ||
				res.Cleanup.NRPTCleaned != (run && failure != "cleanup") || res.Cleanup.DNSFlushed != (run && failure != "flush") ||
				!run && res.Cleanup.Mode != "skipped" {
				t.Fatalf("incorrect guard for %s (recover=%t)", failure, recoverLegacy)
			}
		}
	}
}
