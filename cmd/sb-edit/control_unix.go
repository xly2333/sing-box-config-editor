package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func controlUnixSvc(wd, explicitRoot, act, config string) serviceResult {
	root := detectBoxRoot(wd, explicitRoot)
	svc := filepath.Join(root, "scripts", "box.service")
	_, svcErr := os.Stat(svc)
	proxy, on, off := detectProxyScript(root)
	start := act == "start" || act == "restart"
	if !start && act != "stop" && act != "recover" {
		return serviceResult{Message: "不支持的操作: " + act}
	}
	rel := firstNonEmpty(strings.TrimSpace(config), "config.json")
	full, err := resolveSafeFilePath(wd, rel)
	if err != nil {
		return serviceResult{Message: err.Error()}
	}
	if svcErr == nil || proxy != "" {
		if !sameFile(wd, filepath.Join(root, "sing-box")) || !samePath(full, filepath.Join(wd, "config.json")) {
			return serviceResult{Message: "box4 脚本仅支持其 sing-box/config.json，请先激活为启动配置"}
		}
	}
	if start {
		if svcErr != nil {
			return serviceResult{Message: "未找到 box.service"}
		}
		if chk := checkDiskConfigBeforeStart(wd, explicitRoot, rel); !chk.OK {
			return serviceResult{Message: "无法启动: " + chk.Output}
		}
	}
	var logs []string
	var failure error
	run := func(path, arg string) {
		out, e := runShellScript(path, arg)
		if e != nil {
			failure = errors.Join(failure, e)
			out += " " + e.Error()
		}
		logs = append(logs, fmt.Sprintf("[%s %s] %s", filepath.Base(path), arg, out))
	}
	if act != "start" {
		canStop := svcErr == nil
		if canStop {
			own, foreign, e := scopedProcesses(wd, explicitRoot, rel)
			if e != nil {
				failure = e
			} else if foreign || len(own) > 1 {
				failure = errors.New("检测到其他配置或无法确认归属，拒绝调用停止脚本")
			}
			canStop = failure == nil
			if !canStop && act != "recover" {
				return serviceResult{Message: failure.Error()}
			}
		}
		if act == "recover" {
			for _, pair := range [][2]string{{"box.tproxy", "stop"}, {"box.iptables", "disable"}} {
				script := filepath.Join(root, "scripts", pair[0])
				if _, e := os.Stat(script); e == nil {
					run(script, pair[1])
				} else if !os.IsNotExist(e) {
					failure = errors.Join(failure, e)
				}
			}
		} else if proxy != "" {
			run(proxy, off)
		}
		if canStop {
			run(svc, "stop")
		} else if svcErr != nil && !os.IsNotExist(svcErr) {
			failure = errors.Join(failure, svcErr)
		}
		if svcErr != nil || act == "recover" {
			failure = errors.Join(failure, stopWorkspace(wd, explicitRoot, config))
		} else if ps, _, e := scopedProcesses(wd, explicitRoot, rel); e != nil {
			failure = errors.Join(failure, e)
		} else if len(ps) > 0 {
			failure = errors.Join(failure, errors.New("内核未退出"))
		}
	}
	if start && failure == nil {
		run(svc, "start")
		if failure == nil {
			failure = waitForStart(wd, explicitRoot, rel)
		}
		if failure == nil && proxy != "" {
			if b := detectBox4(wd, explicitRoot); b == nil || b.ProxyMethod != "CORE" {
				run(proxy, on)
			}
		}
	}
	if failure != nil {
		logs = append(logs, failure.Error())
	}
	running := workspaceRunning(wd, explicitRoot)
	return serviceResult{OK: failure == nil, Running: &running, Message: strings.Join(logs, "\n")}
}
