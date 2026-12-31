# 跨端行为不变量与契约（`docs/invariants.md`）

本文档沉淀 `sing-box-config-editor` 在 Windows 桌面、Android Root、Node 便携版、KernelSU WebUI 与浏览器端的关键行为契约，供实现与回归核对。

## 1. 网络与 NRPT 恢复边界
- Windows NRPT 恢复仅删除当前工作区精确标记，以及根域且全部 DNS 均属于当前 TUN 的旧标记。
- 受保护 DNS 始终排除在旧标记迁移之外，防止误删系统或外部解析器条目。
- MagicDNS 修复复用既有检测条件与实际直连标签；广告放行检查同时覆盖 DNS 与路由规则；未引用 Provider 仅使用已解析的伴生信息。

## 2. 工作区身份、冲突与重读锁写
- 写入请求必须携带发起时的 `expectedWorkDir`；跨工作区冲突返回 `409`（`WORKSPACE_MISMATCH`），并拒绝迟到响应。
- 伴生文件读取或解析失败时禁止覆写目标配置。
- Go 与 Node 的文件读取均返回实际 `workDir`（含 `404` 与 `413`）。
- 首屏快照与伴生读取错配时触发写锁并重读一次；重读必须确认来源，持续错配则保留草稿并维持写锁。

## 3. 静态资源与路由回退
- 缺失 `/assets/*` 与明确静态后缀资源必须返回非 HTML 的 `404`，并带安全响应头。
- 前端单页路由仍正常回退首页，不与静态资源 `404` 混淆。

## 4. Provider 合并与备份安全
- 环境与后备配置列表只接受字符串数组；顶栏须单独隔离渲染异常。
- 分析、体检与伴生加载合并两种 Provider 字段（`providers` / `outbound_providers`）；编辑优先选择非空原字段。
- 备份采用严格独占创建（覆盖前失败即中止），核对本次新增备份及原始字节；载入 `source_*.bak` 前必须二次确认。

## 5. 激活确认、草稿与撤销重做
- 激活方案遇跳过预检（`409`、`skipped`、`needsConfirm`）必须二次确认后，方可带 `forceSkipCheck: true` 重试；工作目录冲突禁止强制重试。
- 刷新状态、保存 `tproxy.conf`、取消切换目录均须保留未保存草稿。
- 撤销与重做共用原子状态；React 更新器内禁止嵌套 `setState`。

## 6. 交互、沙盒复用与性能预算
- 禁用原生 `window.confirm` / `window.prompt` / `window.alert`；弹窗焦点闭环，危险确认即使已聚焦也拦截 `Enter`。
- 桌面复用走 `/api/env?probe=identity`，仅返回 `adapter`、`backend`、`version`、`workDir`，跳过内核版本与进程扫描；四项须全匹配，拒绝跳转、相对路径与异目录。
- 动态端口启动，操作前核对身份；初始化或关闭失败也须回收沙盒并等待子进程退出。
- 性能门禁要求每轮具备有效 LCP 条目且 LCP、FCP、内容时间均有限且大于 0；首屏并发预取环境与配置，不恢复 `core-engine` 手动分包。
