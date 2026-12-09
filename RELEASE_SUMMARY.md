# NeoESLyric 第 3 轮正式交付

日期：2026-12-08  
交付目录：D:\AiWorkSpace\CodexWorkspace\prod\NeoESLyric  
实机范围：仅使用 test 项目内的 .portable-fb2k-test。所有窗口等待、UI 输入和播放进程均按已核验便携 PID 与可执行路径过滤。没有启动、安装或操作主力播放器 D:\foobar2000。

## 双插件实机联调

scripts/card_round3_portable.py 最终复跑通过 37/37 项。双插件联调使用 PID 36156，其映像为：

D:\AiWorkSpace\CodexWorkspace\test\NeoESLyric\.portable-fb2k-test\foobar2000.exe

无 NeoESLyric 降级联调用 PID 28792，映像同样是该便携播放器。两次进程及其 WebView2 子进程均正常退出。联调验证了：

- 静止点击封面打开 NeoESLyric 全屏；重复点击保持同一全屏窗口；拖动超过 6 DIP 时只移动卡片。
- 卡片播放/暂停打开罗马音桌面歌词；由卡片打开的窗口在暂停时关闭；手动打开的桌面歌词不会被卡片误关；恢复播放沿用同一曲目与进度。
- 原生输出菜单有唯一选中的 radio 项，选择后 selectedId 回读一致，foobar2000 输出设备恢复原值，Windows 默认音频端点未改变。
- 常规与窄卡四个按钮命中对应绘制位置，进度条单独可用。
- 移除 NeoESLyric 后，悬浮卡片播控与输出设备切换仍可用。
- 测试启动前后均未发现主力播放器进程；最终播放器进程列表为空。

本机没有不可用输出设备行，因此本轮没有可见灰显行供实机检查；自动化断言在零不可用行的环境中通过。

## 无探针启动冒烟

scripts/normal_smoke.py 最终复跑通过 19/19 项，便携 PID 为 27184，映像仍为 .portable-fb2k-test\foobar2000.exe。测试开关和 probe 均关闭；检查了正式组件包内容、DUI/WebView2 初始化、隐藏全屏预热、共享 WebView2 环境、无意外歌词窗口及正常退出。31 个 NeoESLyric 包内文件与便携安装内容匹配。播放器与 WebView2 均退出，合成音频副本已删除，项目源夹具哈希未变。

测试过程中处理了四处验收工具误判或覆盖问题，均未修改两款组件业务源码：
1. Win32 原生 #32768 菜单的 GW_OWNER 返回 0；菜单归属现在直接按菜单 HWND 自身的 GetWindowThreadProcessId 与已验证便携 PID 比较。
2. 进度条事件由独立线程写日志；测试改为等待事件并按文件字节偏移读取 UTF-8 日志。
3. 封面点击位置可能被其他窗口覆盖；测试只在确认目标点底层窗口属于当前便携 PID 后移动本项目卡片，并重新验证命中窗口。
4. 隐藏预热全屏的 HWND 不可见时，WebView2 controllerVisible 应为 true；normal_smoke 就绪条件已与该行为及最终断言一致。

## 正式文件与成品校验

prod 保留可构建源码、构建脚本、离线测试、README、许可文件与成品；没有复制便携环境、evidence、node_modules、任务提示词或历史报告。README 已更新为正式发布路径，stage1b fixture manifest 已改用 prod 内路径。1,256 个可比源码和资源文件与 test 来源逐项 SHA-256 一致（README 与 manifest 为预期路径更新）。

| 成品 | 正式路径 | 字节数 | SHA-256 |
| --- | --- | ---: | --- |
| NeoESLyric 安装包 | D:\AiWorkSpace\CodexWorkspace\prod\NeoESLyric\dist\foo_neo_eslyric.fb2k-component | 16,672,611 | b3eef7824fe4506aa5f58032fe76cc7f74495ef4f9575c08e37ada99a3c5483d |
| NeoESLyric DLL | D:\AiWorkSpace\CodexWorkspace\prod\NeoESLyric\dist\foo_neo_eslyric.dll | 3,619,328 | 63d06537328e352b7553dba49b6e00adef7d8930452a0d61255a312dcb18887b |
| 悬浮卡片安装包 | D:\AiWorkSpace\CodexWorkspace\prod\NeoESLyric\dist\foo_floatcard-1.3.12.fb2k-component | 230,332 | 35d35d7d6d6632223b0b5594dd1918fe51c3226f932487bfe37dedd30a9519ab |

三款成品均已与各自验收来源逐一核对字节数和 SHA-256，结果完全一致。

## 清理记录

- test\NeoESLyric 主体：永久删除便携环境、build、dist、evidence、源码副本、测试、提示词、报告和其他临时内容，共 5,061 个文件、791,421,080 logical bytes。
- test\NeoESLyric\.project-memory：旧 compact-only 阶段转交到 prod 并完成新阶段登记后，永久删除 12 个控制器/历史文件、102,028 logical bytes；test\NeoESLyric 空目录随后删除。test 项目路径现已不存在。
- D:\New project\foobar2000动态效果\build 下六个旧截图帧目录 flash、flash2、vid、vid2、vid3、vid4：共 87 个 PNG、75,412,915 logical bytes，已移动到 Windows 回收站。悬浮卡片源码、构建脚本、SDK、必要构建产物和 dist 安装包仍保留。

以上空间数据是 safe_clean 记录的逻辑文件字节数；卡片截图目录移动到回收站，未按永久释放空间统计。

## 安装步骤

1. 在 foobar2000 x64 2.25 或更新版本中打开 Preferences → Components → Install，选择 prod\NeoESLyric\dist\foo_neo_eslyric.fb2k-component 并按提示重启。
2. 用相同步骤安装 prod\NeoESLyric\dist\foo_floatcard-1.3.12.fb2k-component 并重启；悬浮卡片默认出现在主屏工作区右下角。
3. 在 Default UI 布局编辑器添加 NeoESLyric 歌词面板。双插件联动需要两款组件安装在同一 foobar2000 实例中。

## 阶段登记

旧阶段 native marker 为 card-round1-neo-20261208，曾处于 COMPACTING 且有一个 pending 请求。reconcile 返回 StageStateError，未取得原生压缩完成证据。按控制器的 explicit-new-task 规则，旧请求已记录为 COMPACTION_REQUESTED、completionVerified=false 并退休；这不代表旧压缩完成。

正式阶段 phase-id 为 card-round3-prod-release-20261208，prod 检查点为 .project-memory/STATE.md。native_stage.py 已返回 registered=true；watcher 已启动，策略为 compact-only，等待本轮最终报告 Stop 触发压缩。新阶段 UUID 与精确标记以最终登记回执和最终答复为准。
