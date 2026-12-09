# NeoESLyric 前端

生产资源通过宿主的 `https://neoeslyric.local/` 虚拟域名映射加载。`dist` 中包含页面、经典 Worker、kuromoji 引擎、完整离线 IPADic 词典与许可说明；歌词源请求统一发给 C++ 宿主。

```powershell
npm.cmd ci --cache D:\AiWorkSpace\CodexWorkspace\tools\neoeslyric-deps\npm-cache
npm.cmd test
npm.cmd run build
npm.cmd run test:browser
```

`test:browser` 使用本机现有 Edge 的 headless 临时上下文，所有页面和词典请求由 Playwright 从 `dist` 拦截读取，不启动本地 HTTP 服务。它模拟宿主消息，验证前端、真实 Web Worker 词典、菜单、设置、并行视图与切歌行为。证据保存在 `../evidence/frontend`。该补充测试与实际 foobar2000 DUI / WebView2 安装加载验收分别记录。

宿主消息协议在 `src/bridge/protocol.ts` 和 `src/main.ts`。`window.neoDiagnostics()` 提供当前来源、Worker 状态、帧耗时、行数及错误信息；供隔离环境中的实际 WebView2 验收读取。不会读取播放器其他页面。

普通可打印按键（含空格）在非编辑状态通过 `{type:"host_key",keyCode,repeat}` 交回宿主；文本输入、Ctrl/Alt/Meta 组合、输入法组合阶段与 Tab/Escape/方向键保留原有输入／原生快捷键路径。收到歌词时优先采用合法的消息顶层 `source` 展示当前读取来源，`originalSource` 作为独立顶层元信息回传，不混入显示来源。
