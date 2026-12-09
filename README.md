# NeoESLyric · 阶段 2 体验精修

> **直接安装**：请前往右侧 [Releases](https://github.com/MegumiTvT/NeoESLyric/releases) 下载最新 oo_neo_eslyric.fb2k-component 安装包。如需桌面悬浮卡片联动，请搭配 [foo_floatcard](https://github.com/MegumiTvT/foo_floatcard)。


面向 foobar2000 2.x x64 的全中文歌词组件，组件名为 `foo_neo_eslyric.dll`，当前入口为 Default UI 的「NeoESLyric 歌词」。C++ 负责播放同步、本地歌词、缓存与在线搜词，WebView2 负责离线日语分词、注音与歌词渲染。

正式版的双插件实机联调、无探针冒烟、成品 SHA-256 与安装步骤见同目录的 `RELEASE_SUMMARY.md`。源码、构建脚本与离线测试随正式项目提供；便携播放器和验收证据不包含在交付目录中。

## 安装与使用

在 foobar2000 2.x x64 中通过 `Preferences → Components → Install…` 安装交付包。独立便携验收环境不会随正式项目分发；如需运行便携验收脚本，请自行在项目目录准备隔离的 x64 便携播放器。

1. 安装 NeoESLyric 时选择 `dist/foo_neo_eslyric.fb2k-component`；需要悬浮卡片联动时，再安装 `dist/foo_floatcard-1.3.12.fb2k-component`。按提示重启播放器。组件包已包含运行所需资源，不要单独提取 DLL。
2. 使用 Default UI，在 `View → Layout → Enable layout editing mode` 打开布局编辑；右键目标布局位置，选择添加或替换 UI 元素，在播放信息分类中选择 **NeoESLyric 歌词**，然后退出布局编辑。多个面板和独立歌词窗口可以共存；Columns UI 留待后续阶段。
3. 播放歌曲。歌词优先读取内嵌 `LYRICS` / `UNSYNCEDLYRICS` 等标签，再读取同目录同名 `.yrc`、`.qrc`、`.lrc`、`.txt`，随后使用本地缓存；本地均未命中时按设置查询网易云、QQ 音乐和 LRCLIB。外部服务的可用性、曲目收录与逐字数据覆盖会影响结果。
4. 右键歌词可手动搜索和切换候选，选择全标罗马音、仅汉字标平假名或关闭注音，切换罗马音来源，调整歌词偏移，保存、复制、重载歌词或打开缓存目录。双击同步歌词可跳转到对应播放位置。
5. 右键选择「面板外观与设置…」，分别调整小面板字号（12～48px，默认18px）和全屏字号（12～72px，默认36px），滑块与精确数字框双向联动。字体框提供本机已安装字体筛选、自由输入及恢复默认；还可调整注音比例、配色、间距、边距、渐隐、当前行放大与字重，设置封面模糊和混合浓度，选择滚动效果、音源开关和优先级。调整会实时生效并由宿主持久化。
6. 侧边面板默认保留「顶部封面 + 纯歌词」布局。右键勾选「面板展开播控」后，显示紧凑的播放进度、上一首／播放暂停／下一首、音量与静音控制；取消勾选即可收起。
7. 右键选择「全屏显示」，或双击面板空白处／专辑封面，进入覆盖当前显示器的沉浸全屏；也可按无修饰键的 `F11` 或 `Alt+Enter` 切换。全屏左侧显示封面、曲目信息和播控，右侧显示歌词；按 `Esc`、点击退出按钮或右键「退出全屏」返回原面板。双击歌词仍保留定位播放功能。
8. 右键选择「桌面歌词（开关）」显示透明的当前句、上方注音及可选翻译。鼠标移入时显示拖动抓手、锁定、注音和关闭按钮，移出后淡隐；边缘可以调整尺寸。锁定后点击与滚轮穿透，可从面板右键「解锁桌面歌词」恢复操作。主窗 `View → NeoESLyric` 同样提供独立解锁命令，可在 foobar2000 快捷键设置中为其绑定本地或全局快捷键。
9. 右键选择「悬浮歌词（开关）」打开置顶的紧凑多行窗口，拖动标题抓手或空白区域移动，边缘调整尺寸；「背景」滑杆调整玻璃背景不透明度（0.25～1），保留文字清晰度。两种独立窗口均保存位置、尺寸和开启状态，桌面另存锁定状态；退出播放器时保留这些状态供下次恢复，显式关闭窗口则保持关闭。屏幕布局变化后窗口自动回到可见工作区。

桌面和悬浮窗口均由 DirectComposition + CompositionController 逐像素合成，背景 Alpha 为 0。桌面锁定时在必需的 NOREDIRECTIONBITMAP / TOPMOST / TOOLWINDOW 样式上临时增加 TRANSPARENT 与 LAYERED 输入命中兼容位，解锁时移除；显示内容始终来自同一 GPU Visual 树，不调用色键或位图回填接口。

进度条拖动采用防抖发送，松手时提交最终位置；音量、静音和播放状态随播放器变化同步。全屏播控在鼠标静止约 3.5 秒后淡隐，左侧封面与曲目信息用 550ms GPU transform 平滑下移居中，移动鼠标后同步回位；拖动滑杆或打开设备菜单时保持可见。主面板首帧完成后后台预热隐藏全屏，退出全屏淡出隐藏并保留实例，退出播放器时销毁。点击「音频输出设备」可选择播放器提供的共享、独占或其他可用输出模式，列表保留各模式与设备的独立身份；切换仅修改 foobar2000 内部输出，不改变 Windows 默认声卡。设备采用专用音量模式时，滑杆显示「自定义」，通过播放器原生音量控制调整。

「提前」会增加显示时钟的偏移，「延后」会减少显示时钟的偏移。源文件自身的 `[offset:]` 单独保存为 `baseOffsetMs`，实际显示偏移为源偏移加用户微调；「重置偏移」将用户微调归零，保留源文件偏移。

观看歌词时，空格等普通可打印按键通过 `host_key` 桥接交给 foobar2000，原生 AcceleratorKeyPressed 继续负责特殊快捷键；按键经宿主快捷键管理器和标准播放/暂停命令分发，长按 Space 只触发一次。搜词或偏移输入框保留正常空格、Ctrl+A 等文本操作。缓存命中后显示「离线缓存」，原始音源保存在独立的 `originalSource` 元信息中。

## 配置与离线资源

数据存放在这份播放器的 `%fb2k_profile_path%/neo_eslyric/`，包括 `cache/`、设置、诊断记录和 `webview2_data/`。面板、全屏、桌面及悬浮窗口复用进程内 `WebViewEnvManager` 的同一个 WebView2 环境，共享每次切歌的歌词和封面加载结果；新开视图从当前快照初始化。独立窗口状态保存在 `settings.json` 的 `overlayWindows` 下。前端、Worker、kuromoji 引擎和完整词典均从 `https://neoeslyric.local/` 虚拟主机映射加载；运行组件无需本地 HTTP 服务器。

四种视图分别保存注音模式：小面板默认关闭，全屏、桌面及悬浮默认全标罗马音。首屏先显示原文，词典在后台补注音；相邻同时间戳或相差不超过100ms的日中双语行自动合并翻译，中文及制作人信息逐行跳过日语注音，旧缓存也会规范化。全屏预热完成后，其控制器保持后台合成，真实隐藏由父 HWND 负责，隐藏时不会取得焦点。

本地读音纠错文件为 `%fb2k_profile_path%/neo_eslyric/pronunciation_overrides.json`：

```json
{
  "global": { "徒花": "あだばな", "一輪": "いちりん" },
  "tracks": { "aimer|茜さす": { "今日": "きょう" } }
}
```

曲目标识使用小写艺术家名、竖线与歌名，优先级为曲目专属、全局、词典默认。词典加载失败时保留原文展示并提示；源未提供罗马音时提示并回退本地引擎。普通逐行 LRC 默认保留上方注音并按假名拍数（Mora）拟真扫光；设置中可关闭估算并切回整行平滑高亮。真逐字歌词始终使用源时间戳。

## 本机构建

当前脚本面向已核实的 Windows x64 本机工具链：Visual Studio 18 Community 的 MSVC v145、Windows SDK 10.0.26100.0、Python、Node.js 与 npm。需要已安装的兼容 WebView2 Runtime。构建脚本使用现有 SDK 和依赖路径，不会自动安装系统软件。

| 依赖 | 当前来源或版本 |
| --- | --- |
| foobar2000 SDK | `../../prod/SmartTransition/sources/sdk-2026-10-01`，只读复用源码；库输出写入本项目 `build/` |
| WebView2 SDK | `../../tools/neoeslyric-deps/webview2`，NuGet 1.0.4370.26，静态 Loader |
| nlohmann/json | `../../tools/neoeslyric-deps/json/include`，3.12.0 |
| miniz inflate / DES | `../../tools/neoeslyric-deps/miniz` 与 `des`，用于 QQ QRC 解包；相关编译源位于 `native/src/` 或固定依赖目录 |
| 前端 | 锁定的 kuromoji 0.1.2、TypeScript 5.9.3、Vite 6.4.6；完整版本见 `web/package-lock.json` |
| 测试 | tsx、Playwright Core 和现有 Microsoft Edge；不会下载另一份浏览器 |

从项目目录运行 PowerShell：

```powershell
Push-Location web
npm.cmd ci
npm.cmd run build
Pop-Location
python -B scripts/build_native.py
```

前端构建会把 kuromoji、词典与许可文件复制到 `web/dist/`。原生构建使用 Release / x64 / C++20，结果写入 `build/Release-x64/`，随后生成 `dist/` 组件包。`CMakeLists.txt` 提供调用同一 Python 构建入口的目标，原生构建前仍需先完成前端构建。所有路径依赖以脚本中的实际配置为准。

## 验证入口与证据

```powershell
Push-Location web
npm.cmd test
npm.cmd run test:browser
node scripts/test-stage2a-browser.mjs
node scripts/test-stage2b-browser.mjs
node scripts/test-polish-browser.mjs
Pop-Location
python -B tests/native/build_tests.py
python -B tests/native/build_playback_tests.py
python -B tests/native/build_overlay_tests.py
python -B tests/native/build_view_tests.py
# 显式联网测试 C++ 歌词源时使用：
python -B tests/native/build_tests.py --online
# 已安装新组件、启用隔离探针并打开测试播放器后执行：
python -B scripts/stage2a_portable.py
python -B scripts/physical_space_acceptance.py
# Stage2B：安装当前组件并启动项目隔离环境，然后运行真实透明/穿透/重启验收：
python -B scripts/install_portable.py --start-test
python -B scripts/stage2b_portable.py
```

前端单元测试覆盖解析、Hepburn、助词、送假名剥离、词块时轴、60/120 Hz 时钟修正、设置与偏移语义。浏览器补充测试使用项目专属 `tests/ui/.edge-profile/`，从生产 `web/dist/` 拦截提供虚拟主机资源，测试真实 Worker 与词典、菜单、设置、双面板、连续切歌、Seek 和窄面板；它和实际 foobar2000 DUI / WebView2 加载验收分别记录。

`tests/native/build_tests.py` 在 `build/native-tests/` 编译并运行 C++ 服务测试，`--online` 才启用真实在线音源测试。`scripts/portable_acceptance.py` 是针对本项目便携播放器的有界辅助入口，提供合成音频／歌词、播放命令、截图与 probe 操作。构建日志、浏览器截图、测试 JSON 和便携环境证据集中在 `evidence/` 与测试脚本明确记录的输出位置。

阶段 2A 新增 `tests/native/build_playback_tests.py`，检查生产代码使用的播控参数验证、Seek 边界、音量映射及设备 ID；`web/scripts/test-stage2a-browser.mjs` 检查播控防抖、设备菜单及全屏交互。`scripts/stage2a_portable.py` 用于独立便携播放器的真实播控、输出设备、全屏生命周期和环境复用验收，使用项目前置合成音频及探针配置。`scripts/physical_space_acceptance.py` 保留真实 Windows 按键、输入框空格及 Ctrl+A/C/V 回归入口。

## 隔离验收开关

便携播放器根目录同时存在 **`portable_mode_enabled`** 和 **`neo-test-mode`** 时，才启用自动生成 DUI Scratchbox 与本地 JSON probe 的测试辅助。日常布局添加面板无需这些辅助开关。

Scratchbox 内仍然承载同一个 DUI UI 元素，用于隔离环境的创建、加载与尺寸验收。正式桌面／悬浮窗口由各自独立宿主提供，与测试 Scratchbox 分开管理。probe 文件为测试播放器根目录中的 `neo-probe.json` / `neo-probe-result.json`，用于测试读取该组件的页面诊断与执行限定测试动作。完成验收后关闭测试播放器再移除 `neo-test-mode` 及失效的 probe 文件；不要在其他播放器中启用此测试开关。

第三方许可清单见 `THIRD_PARTY_NOTICES.txt` 与 `licenses/`。本正式版的联调结论、未覆盖项与成品包 SHA-256 见 `RELEASE_SUMMARY.md`。

阶段 1B 默认显示顶部封面、歌名／艺术家／音质，下方为纯歌词画布。封面提色驱动深色 Mesh 流光并采用 1 秒过渡，背景 HSL 明度上限为 0.16，强调色按过渡新旧背景峰值校验 WCAG 对比度。封面、自适应高亮、景深与普通 LRC 拟真均可在中文设置中切换。
