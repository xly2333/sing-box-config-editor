package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func controlUnixSvc(workDir, explicitBoxRoot, binName, action, cfgFile string) serviceResult {
	br := detectBoxRoot(workDir, explicitBoxRoot)
	svcScript := filepath.Join(br, "scripts", "box.service")
	_, hasSvc := os.Stat(svcScript)
	proxyScript, enableArg, disableArg := detectProxyScript(br)

	if hasSvc != nil {
		if action == "recover" || action == "stop" {
			killExactCoreProcess(binName)
			r := isProcessRunning(binName)
			return serviceResult{OK: true, Running: &r, Message: "已终止 " + binName + " 进程"}
		}
		return serviceResult{OK: false, Message: fmt.Sprintf("未找到 %s，请在终端执行 %s", svcScript, action)}
	}

	if action == "start" || action == "restart" {
		if chk := checkDiskConfigBeforeStart(workDir, explicitBoxRoot, cfgFile); chk != nil && !chk.OK {
			return serviceResult{OK: false, Message: "sing-box check 未通过，已中止操作以防断网：\n" + chk.Output}
		}
	}

	var logs []string
	addLog := func(tag, out string, err error) {
		if out != "" {
			logs = append(logs, fmt.Sprintf("[%s] %s", tag, out))
		} else if err != nil {
			logs = append(logs, fmt.Sprintf("[%s] %v", tag, err))
		}
	}

	switch action {
	case "start":
		out, err := runShellScript(svcScript, "start")
		addLog("box.service start", out, err)
		if err != nil {
			r := isProcessRunning(binName)
			return serviceResult{OK: false, Running: &r, Message: strings.Join(logs, "\n")}
		}
		proxyOK := true
		if proxyScript != "" {
			out2, err2 := runShellScript(proxyScript, enableArg)
			addLog(filepath.Base(proxyScript)+" "+enableArg, out2, err2)
			if err2 != nil {
				proxyOK = false
			}
		}
		r := isProcessRunning(binName)
		msg := strings.Join(logs, "\n")
		if msg == "" {
			msg = "box4 服务与透明代理已启动"
		}
		return serviceResult{OK: proxyOK, Running: &r, Message: msg}

	case "stop":
		if proxyScript != "" {
			out, err := runShellScript(proxyScript, disableArg)
			addLog(filepath.Base(proxyScript)+" "+disableArg, out, err)
		}
		out2, err2 := runShellScript(svcScript, "stop")
		addLog("box.service stop", out2, err2)
		r := isProcessRunning(binName)
		msg := strings.Join(logs, "\n")
		if msg == "" {
			msg = "box4 服务与透明代理已停止"
		}
		return serviceResult{OK: err2 == nil, Running: &r, Message: msg}

	case "restart":
		if proxyScript != "" {
			out, err := runShellScript(proxyScript, disableArg)
			addLog(filepath.Base(proxyScript)+" "+disableArg, out, err)
		}
		out1, err1 := runShellScript(svcScript, "stop")
		addLog("box.service stop", out1, err1)
		time.Sleep(1 * time.Second)
		out2, err2 := runShellScript(svcScript, "start")
		addLog("box.service start", out2, err2)
		if err2 != nil {
			r := isProcessRunning(binName)
			return serviceResult{OK: false, Running: &r, Message: strings.Join(logs, "\n")}
		}
		proxyOK := true
		if proxyScript != "" {
			out3, err3 := runShellScript(proxyScript, enableArg)
			addLog(filepath.Base(proxyScript)+" "+enableArg, out3, err3)
			if err3 != nil {
				proxyOK = false
			}
		}
		r := isProcessRunning(binName)
		msg := strings.Join(logs, "\n")
		if msg == "" {
			msg = "box4 服务已安全重启并应用新配置"
		}
		return serviceResult{OK: proxyOK, Running: &r, Message: msg}

	case "recover":
		for _, pair := range [][2]string{
			{filepath.Join(br, "scripts", "box.tproxy"), "stop"},
			{filepath.Join(br, "scripts", "box.iptables"), "disable"},
		} {
			if _, err := os.Stat(pair[0]); err == nil {
				out, err := runShellScript(pair[0], pair[1])
				addLog(filepath.Base(pair[0])+" "+pair[1], out, err)
			}
		}
		out2, err2 := runShellScript(svcScript, "stop")
		addLog("box.service stop", out2, err2)
		killExactCoreProcess(binName)
		r := isProcessRunning(binName)
		msg := "紧急恢复网络完成：已撤回透明代理规则并停止内核。"
		if len(logs) > 0 {
			msg += "\n" + strings.Join(logs, "\n")
		}
		return serviceResult{OK: true, Running: &r, Message: msg}
	}
	return serviceResult{OK: false, Message: "不支持的操作: " + action}
}
