# NeoESLyric 第一阶段详细设计文档

> **项目定位**：面向 foobar2000 2.x（x64）的现代全中文歌词插件（`foo_neo_eslyric.dll`），采用 **C++ 轻量宿主壳 + Edge WebView2 渲染引擎** 架构。
> **核心亮点**：复刻 ESLyric 核心工作流，原生支持 **日语上方逐字罗马音 / 汉字平假名注音 + 逐字卡拉OK扫光 + 翻译三层排版**，并采用现代液态玻璃质感与舒缓过渡动画。

---

## 1. 总体架构与分阶段边界

### 1.1 系统架构图

```mermaid
flowchart LR
    subgraph FB2K["foobar2000 2.x (x64) 进程"]
        UI["DUI / CUI 面板宿主<br/>(共享 Win32 子窗口)"]
        CB["播放状态回调<br/>play_callback_static"]
        CORE["C++ 核心服务<br/>搜词(WinHTTP) / 本地读写 / 缓存 / 封面"]
        ENV["WebView2 单例环境管理<br/>CoreWebView2Environment"]
    end

    subgraph WV2["WebView2 渲染层 (虚拟域名 https://neoeslyric.local)"]
        BRIDGE["消息桥接层<br/>PostWebMessageAsJson"]
        CLOCK["本地高帧率时钟<br/>rAF 插值 + 漂移平滑"]
        WORKER["Web Worker<br/>kuromoji.js 分词 + 平文式转换 + 词块对齐"]
        RENDER["液态玻璃歌词视图<br/>Ruby 注音 / 逐字扫光 / 交互菜单 / 设置抽屉"]
    end

    UI --> ENV
    CB -->|"基准时间 / 曲目 / 封面"| BRIDGE
    CORE <-->|"搜词 / 保存 / 偏移 / 配置"| BRIDGE
    ENV --> WV2
    BRIDGE --> CLOCK
    BRIDGE --> WORKER
    CLOCK --> RENDER
    WORKER -->|"RubyCluster 渲染模型"| RENDER
```

### 1.2 第一阶段（MVP）交付范围

第一阶段聚焦把**内嵌面板 + 逐字罗马音 + 搜词缓存 + 基础外观与右键菜单**做到“装上就能日常爽用”：

| 模块 | 第一阶段实现内容（极简面板 + 视觉与注音核心） | 第二阶段实现内容（沉浸播控 + 多形态窗口） | 第三阶段实现内容（高阶细节） |
| :--- | :--- | :--- | :--- |
| **插件宿主与布局形态** | foobar2000 2.x x64 DUI 组件（`.fb2k-component`），侧边嵌入面板采用**极简纯歌词画布**（默认无杂字、无常驻栏）；预留 `ILyricPanelHost` 抽象，不引入 Columns UI SDK | **沉浸播放视图 / 全屏模式**（及面板可选展开播控模式，鼠标静止数秒自动淡隐控制区）、**DirectComposition 透明鼠标穿透桌面歌词**、**悬浮歌词窗** | Columns UI 面板入口、自定义布局模板引擎 |
| **播控与音频设备** | `album_art_manager_v2` 读取内嵌/同目录专辑封面并推送前端；播放时间单调同步 | `playback_control` 完整播控（播放/暂停/切歌/防抖进度拖动/音量静音双向同步）；`output_manager_v2` 枚举输出设备（兼容 WASAPI 独占/共享）一键切换，不动系统默认声卡 | 频谱/波形可视化扩展 |
| **视觉与动态配色** | **Apple Music 风格随专辑动态背景**（提色 1 主色 + 2~3 辅色、Mesh Gradient 缓慢流光、0.8s~1.2s 舒缓过渡、HSL/OKLCH 深色明度上限钳制防刺眼）；**随专辑色自适应歌词高亮**（WCAG ≥ 4.5:1 / 理想 ≥ 7:1）与三层层次（已扫过 / 未扫过 / 非当前行景深） | 全屏液态玻璃专辑卡片与投影、控制区自动淡隐/浮现动效、桌面歌词独立外观 | 图片轮播/随机轮播、更多细节微调 |
| **歌词获取与存储** | 本地优先（音频内嵌标签 → 同目录文件 → 本地缓存）→ 在线搜词（网易云 YRC / QQ 音乐 QRC / LRCLIB 兜底），支持保存与缓存 | 补齐 QQ QRC 解密、酷狗 KRC 等更多真逐字音源；歌词编辑/删除/编码切换/歌词信息 | 更多小众音源、批量搜词、自定义脚本音源 |
| **日语注音与扫光** | 前端 Web Worker 内置 `kuromoji.js`，修正平文式（含助词规则）、3 种注音模式切换、YRC/QRC 词块聚合对齐、普通 LRC 自动拟真扫光（带开关）、源自带/本地引擎切换、读音纠错词典扩展口 | 界面内可视化读音纠错编辑入口 | 批量词典管理 |

---

## 2. C++ 宿主与 WebView2 规范

### 2.1 DUI 面板宿主与扩展预留设计

- 抽离统一的面板载体类 `LyricPanelWindow`（Win32 `WS_CHILD | WS_CLIPCHILDREN`），负责管理 `ICoreWebView2Controller`、尺寸自适应（`WM_SIZE`）与 DPI 缩放，使核心渲染与宿主 UI 框架解耦。
- **第一阶段仅实现并编译 Default UI 入口**：实现 `ui_element_v2` / `ui_element_instance`，**不引入、不编译 Columns UI SDK**，将首期构建风险降到最低。
- 架构上预留 `ILyricPanelHost` 抽象接口，后续阶段如需扩展 Columns UI（`uie::window`）或全屏/悬浮窗口，只需新增薄包装层挂载 `LyricPanelWindow`。
- 每个面板实例持有独立的 `panelId` 配置，支持在同一布局中放多个视图或后续扩展全屏窗口。

### 2.2 单一 `CoreWebView2Environment` 内存控制

- 进程内维护全局单例 `WebViewEnvManager`：
  - 数据目录固定在 `%fb2k_profile_path%\neo_eslyric\webview2_data\`。
  - 所有视图（内嵌面板、阶段二的全屏页、悬浮歌词、桌面歌词）**强制复用同一个 `CoreWebView2Environment`**，共享浏览器主进程与 GPU 进程，避免多开浏览器进程导致内存飙升。
- **静态资源加载规范（强约束）**：前端页面、JS/CSS bundle 以及日语分词词典（`kuromoji` 词典包）**必须**通过 `ICoreWebView2_3::SetVirtualHostNameToFolderMapping` 映射到虚拟主机（如 `https://neoeslyric.local/`）加载，**严禁直接走 `file://` 协议**，彻底避免词典 `fetch`/`XHR` 被浏览器 CORS 拦截；不启本地 HTTP 端口、零防火墙弹窗、完全离线可用。
- **网络请求归 C++**：在线歌词搜索统一由 C++ 后台线程池通过 `WinHTTP` 发起，规避浏览器 CORS 限制，也方便统一管理超时、代理与本地缓存写入。

### 2.3 foobar2000 快捷键透传机制

WebView2 获得焦点后容易“吃掉”宿主快捷键，因此必须显式处理：
1. 监听 `ICoreWebView2Controller::add_AcceleratorKeyPressed`。
2. **焦点态区分**：
   - 前端维护 `isTextInputFocused` 状态（如正在搜词输入框或偏移输入框打字），变化时同步给 C++。
   - 仅当 `isTextInputFocused == true` 时，允许 WebView2 消费常规输入键（字母、退格、回车、Ctrl+A/C/V）。
   - 其他情况下（常规看歌词状态）：拦截非页面必需按键，设置 `Handled = TRUE` 并将按键消息转发至 `core_api::get_main_window()`（如空格暂停/播放、方向键快进、媒体键、foobar2000 自定义全局/局部快捷键）。
3. 鼠标点击歌词面板滚动或选句后，不长期霸占主窗口播放控制体验；同时保留右键呼出 NeoESLyric 中文菜单的能力。

### 2.4 第二阶段透明鼠标穿透桌面歌词预留方案

为避免 Windows 上常见的 `WS_EX_LAYERED` + `LWA_COLORKEY` 与 WebView2 组合产生黑边、锯齿或无法半透明渲染的兼容坑，阶段二桌面歌词提前锁定以下架构：

- **首选方案：`DirectComposition` + `CoreWebView2CompositionController`**
  - 窗口样式：`WS_POPUP | WS_EX_NOREDIRECTIONBITMAP | WS_EX_TOPMOST | WS_EX_TOOLWINDOW`。
  - 通过 `IDCompositionDevice` 创建 Visual 树，将 `ICoreWebView2CompositionController` 绑定到根 Visual，并设 `DefaultBackgroundColor = {0, 0, 0, 0}`。
  - **优势**：真正的硬件加速逐像素透明（Premultiplied Alpha），文字发光、液态玻璃描边、平滑渐变全无毛边；锁定穿透时只需切换 `WS_EX_TRANSPARENT`，并可配合热键或轻量唤醒条解锁。
- **第一阶段预留点**：
  - `WebViewEnvManager` 预留 `CreateCompositionController` 工厂方法；
  - 前端渲染组件与通信协议按 `viewMode: "panel" | "fullscreen" | "floating" | "desktop"` 解耦，阶段二无需重写歌词引擎。

---

## 3. 播放时间同步与高帧率插值

### 3.1 C++ 基准时间推送

- 通过 `play_callback_static` 监听：`on_playback_new_track`、`on_playback_time`、`on_playback_seek`、`on_playback_pause`、`on_playback_stop`、`on_playback_edited`。
- 每次状态变更或每秒心跳时，C++ 使用单调时钟（`std::chrono::steady_clock`）采集当前精确播放位置，推送轻量 JSON 消息：

```json
{
  "type": "playback_sync",
  "trackId": "sha1_or_path_key",
  "isPlaying": true,
  "positionMs": 136420,
  "durationMs": 330000,
  "hostTickMs": 984512340
}
```

### 3.2 前端 `requestAnimationFrame` 本地插值

- 前端记录锚点 `(anchorPosMs, anchorPerfNowMs)`，每帧计算：
  - `rawMs = anchorPosMs + (isPlaying ? (performance.now() - anchorPerfNowMs) : 0)`
  - `displayMs = rawMs + lyricOffsetMs`
- **抗抖动漂移修正**：
  - 收到新的 `playback_sync` 时，计算预测值与宿主真实值的偏差 `delta`：
  - `|delta| > 80ms`（如用户拖动进度条、切歌）：立即硬同步；
  - `15ms < |delta| <= 80ms`：在接下来 200ms 内线性平滑吸收偏差，杜绝进度条回跳或扫光卡顿；
  - `|delta| <= 15ms`：保持本地插值不动，确保 60/120fps 逐字扫光丝滑连贯。

---

## 4. 本地优先的歌词加载、搜词与缓存链路

### 4.1 四级查找优先级

切歌后按以下顺序查找，命中即展示，避免无谓联网：

1. **音频内嵌标签**：通过 foobar2000 `file_info` 读取 `LYRICS`、`UNSYNCEDLYRICS` 等常见标签（自动识别是否含 YRC/QRC/增强 LRC 逐字标记）。
2. **同目录本地歌词文件**：按优先级扫描音频所在目录：
   - `<音频同名>.yrc` → `<音频同名>.qrc` → `<音频同名>.lrc` → `<音频同名>.txt`
   - 兼容 `<艺术家> - <标题>.lrc` 命名格式。
3. **本地缓存目录**：`%fb2k_profile_path%\neo_eslyric\cache\<trackFingerprint>.json`（保存完整结构化歌词、翻译、源自带罗马音、用户调整的 `offsetMs` 及来源元信息）。
4. **在线自动搜词与回写缓存**：
   - 并发查询内置音源（网易云音乐优先取 YRC + `tlyric` 翻译 + `romalrc`/`yromalrc`；QQ 音乐取 QRC + 翻译；LRCLIB 兜底）。
   - 按“歌名/歌手匹配度 + 时长误差 ≤ 3s + 是否有逐字时间戳 + 是否有翻译”综合打分，自动选最优结果并写入本地缓存。

### 4.2 统一内部歌词数据模型（IR）

无论来源是 YRC、QRC、增强 LRC（`<mm:ss.xx>`）还是普通逐行 LRC，均由解析器归一化为统一模型：

```ts
interface LyricDocument {
  format: "word_synced" | "line_synced" | "unsynced";
  source: "embedded" | "local_file" | "cache" | "netease" | "qqmusic" | "lrclib";
  offsetMs: number;
  hasSourceRomaji: boolean;
  lines: LyricLine[];
}

interface LyricLine {
  index: number;
  startMs: number;
  endMs: number;
  text: string;                 // 日语/原语言原文
  translation?: string;         // 中文翻译
  sourceRomaji?: string;        // 源自带罗马音（逐行或逐词）
  charSpans?: CharTimeSpan[];   // 逐字原始时间片（仅 word_synced 有值）
}

interface CharTimeSpan {
  charStart: number;            // 在 line.text 中的起始字符索引
  charEnd: number;              // 结束字符索引（左闭右开）
  startMs: number;
  endMs: number;
}
```

---

## 5. 日语分词、注音与逐字扫光聚合对齐算法

这是本插件最核心的技术模块，运行在前端独立 **Web Worker** 中，避免阻塞歌词滚动渲染。

### 5.1 轻量分词与修正平文式（Hepburn）规则

- **分词引擎**：`kuromoji.js`（IPADic 词典打包于本地资源目录，启动后在 Worker 内懒加载一次并常驻内存）。
- **语言判定**：对每行检测是否含假名（平/片假名）或结合整首歌假名占比判定为日语歌，非日语行直接透传不误注音。
- **修正平文式（Modified Hepburn）核心规则**：
  - 音节映射：`し→shi`、`ち→chi`、`つ→tsu`、`ふ→fu`、`じ/ぢ→ji`、`しゃ→sha`、`ちゃ→cha`、`じゃ→ja`。
  - **助词特判**（基于 kuromoji 词性 `pos === "助詞"`）：
    - `は` → `wa`（非助词如「花 はな」仍为 `hana`）
    - `へ` → `e`
    - `を` → `o`
  - **促音（っ/ッ）**：双写后续辅音（后接 `ch` 时写为 `tch`，如 `マッチ→matchi`）。
  - **拨音（ん/ン）**：后接元音或 `y` 行时加撇号隔断（如 `しんや→shin'ya`），避免歧义。
  - **长音**：采用适合跟唱阅读的连贯写法（默认 `ou`/`ei`/`aa` 等标准跟唱拼写，预留“长音符号 `ō`”开关）。
- **三种注音模式切换**：
  1. `romaji_all`（默认）：所有日语词块上方标注罗马音；
  2. `furigana_kanji`：仅汉字部分上方标平假名（自动剥离送假名，例如 `駆け抜けてく` 仅给 `駆` 标 `か`、`抜` 标 `ぬ`）；
  3. `off`：关闭上方注音，仅显示原文 + 翻译。

### 5.2 YRC/QRC 单字时间戳与汉字词块聚合对齐方案

> **痛点**：YRC/QRC 的时间戳是按**单个汉字或任意切分块**给的（例如 `[1550,250]徒`、`[1800,300]花`），而日语读音是按**词块**生成的（`徒花` → `adabana`，7 个拉丁字母无法一对一拆分给 2 个汉字）。强行按字拆分必然导致扫光错位。

**解决方案：字符区间聚合 + 分段线性扫光（`RubyCluster`）**

1. **构建字符时间轴**：
   - 将一行内所有 `CharTimeSpan` 映射到 `line.text` 的精确字符下标 `[0, L)`。
   - 若某原始时间片覆盖多个字符，按字符数等比例细分为子时间片（保留原边界）。
2. **词块区间对齐**：
   - `kuromoji` 分词输出的每个 token 严格覆盖原文的 `[charStart, charEnd)`，拼接后与 `line.text` 逐字一致。
   - 对每个 token 生成一个 `RubyCluster`：
     - `surface`：原文词块（如 `徒花`）
     - `ruby`：注音文本（如 `adabana` 或 `あだばな`）
     - `startMs` = 该区间内首个字符的 `startMs`
     - `endMs` = 该区间内末尾字符的 `endMs`
     - `subSpans` = 该词块内部包含的所有原始字符时间片（如 `[徒: 1550~1800, 花: 1800~2100]`）
3. **无错位同步扫光计算**：
   - 对任意时刻 `t`：
     - 计算词块内已完成字符进度：若 `t` 落在第 `i` 个子时间片内，则局部进度 `p = (i + (t - sub[i].startMs) / (sub[i].endMs - sub[i].startMs)) / subSpans.length`。
     - **上方罗马音 (`<rt>`) 与下方日语原文 (`<rb>`) 共用同一个进度值 `p`（0% ~ 100%）**，通过 CSS `background-clip: text` + 线性渐变精确推进扫光边界。
     - **效果**：唱完「徒」进入「花」的瞬间，上方的 `adabana` 同步扫过中点，彻底杜绝罗马音跑得比汉字快或慢的错位感。
   - **无逐字时间戳时的自动兜底（拟真扫光）**：
     - 当歌曲本身**带有真逐字时间戳**（YRC / QRC / KRC / 增强 LRC）时，严格使用真逐字进度，**绝不启用拟真扫光**。
     - 当歌曲**仅为普通逐行 LRC（无 `charSpans`）**时，保留完整 `RubyCluster` 上方注音排版，并**默认自动启用“拟真逐字扫光”**（按该句持续时长与词块音节/假名拍数权重估算扫光进度，同时在设置中提供开关可随时切换回整行平滑高亮）。
     - 后续阶段持续补齐更多真逐字音源（QQ 音乐 QRC 解密、酷狗 KRC 等），尽量提高真逐字命中率。

### 5.3 罗马音来源切换与读音纠错扩展

- **来源切换**：
  - `local_engine`（默认）：本地 kuromoji 引擎生成，保证逐词精确对齐到日语正上方；
  - `source_romaji`：优先使用歌词源自带的罗马音（若源带逐词罗马音则走词块渲染，若仅逐行罗马音则在原文上方以整行注音呈现；源无罗马音时自动提示并回退本地引擎）。
- **读音纠错扩展机制**：
  - 预留本地覆盖文件 `%fb2k_profile_path%\neo_eslyric\pronunciation_overrides.json`：
    ```json
    {
      "global": {
        "徒花": "あだばな",
        "一輪": "いちりん"
      },
      "tracks": {
        "aimer|茜さす": {
          "今日": "きょう"
        }
      }
    }
    ```
  - Worker 启动及切歌时加载该词典，在平文式转换前按“曲目专属 > 全局词典 > kuromoji 默认读音”的优先级替换读音，方便后续随时修正生僻词或歌词特殊念法（当て字）。

---

## 6. 双形态布局、动态配色与视觉交互规范

### 6.1 双形态布局（极简嵌入 vs 沉浸播控）

1. **形态一：侧边嵌入面板（第一阶段落地，对应主界面右侧红框竖栏）**
   - **默认采用“顶部专辑封面 + 下方极简歌词”竖向布局**：顶部展示当前高清专辑封面（柔和圆角液态玻璃质感）与精简曲目信息（歌名 / 艺术家 / 音质），下方为干净克制的纯歌词滚动区（无常驻按钮栏与杂字），可直接完整接管主界面右侧整条红框区域；
   - 设置中提供**“显示顶部专辑封面”开关**（默认开启），若外部布局已有独立封面组件，也可一键关闭切回纯歌词画布。
   - 所有操作（搜词、注音切换、偏移、保存、设置、全屏）均通过右键中文菜单按需呼出。
2. **形态二：沉浸播放视图 / 全屏模式 & 面板可选展开模式（第二阶段落地）**
   - 采用 Apple Music 经典沉浸布局：高清专辑封面（液态玻璃质感与柔和投影）、歌名/艺术家、精确拖动进度条（带防抖防卡顿）、播放/暂停/上一首/下一首、音量滑块（含静音）以及播放设备快速切换弹层。
   - **自动淡隐交互**：鼠标静止数秒后，控制区柔和淡隐为纯粹的封面 + 歌词画面；鼠标移动时立即平滑浮现。

### 6.2 C++ 原生播控与设备切换桥接

- **专辑封面提取（第一阶段）**：通过 foobar2000 SDK 的 `album_art_manager_v2` 读取当前曲目内嵌封面及同目录封面，经虚拟主机/内存流安全传给 WebView2，既用于封面显示，也用于动态取色。
- **播放控制桥接（第二阶段）**：通过 `playback_control` 暴露播放/暂停、上一首/下一首、防抖进度跳转（Seek）、音量 dB 调节与静音切换，并与 `play_callback_static` 实时双向同步。
- **音频输出设备切换（第二阶段）**：通过 `output_manager_v2` 枚举 foobar2000 内所有可用输出设备与模式（完整兼容 WASAPI 独占/共享、默认输出等），前端以简洁的液态玻璃弹出菜单一键切换当前播放器输出，**绝不改动 Windows 系统默认声卡**。

### 6.3 Apple Music 风格随专辑动态背景（深色氛围流光）

- **封面取色与流光生成**：切歌时从当前专辑封面提取 1 个主色与 2～3 个辅助色，驱动缓慢流动的多点弥散渐变（Mesh Gradient）+ 液态玻璃质感背景；切歌色彩切换采用 **0.8s～1.2s 舒缓平滑过渡**。
- **深色高级感亮度钳制（严防亮底刺眼）**：
  - 在 **OKLCH / HSL** 色彩空间对提取出的所有背景色进行**明度上限钳制**（例如 HSL 亮度严格压制在深邃区间并保留恰当饱和度），同时叠加柔和暗层与微噪点/液态玻璃层次；
  - 即使遇到纯白、亮黄、浅粉等高亮封面，背景也会被优雅压暗为对应色系的深邃氛围底色，绝不出现惨白刺眼底色；
  - 无封面时优雅回落到默认深色液态玻璃主题。

### 6.4 随专辑色自适应的歌词高亮与三层视觉层次

- **动态自适应高亮色（严禁写死单一死板颜色）**：
  - 基于当前专辑主色动态生成高亮度微调强调色（高明度亮白叠加专辑主色的柔和色相与微弱光晕），使逐字扫光（含上方罗马音）与整首歌的氛围自然呼应；
  - **强制可读性校验**：计算强调色与压暗后流光背景峰值亮度的相对对比度，自动调整明度以确保**强制满足 WCAG ≥ 4.5:1（理想 ≥ 7:1）**，任何封面下都清晰锐利。
- **三层视觉层次清晰可辨**：
  1. **已扫过的高亮字（含上方罗马音）**：高对比度发光强调色 + 平滑字重/微幅放大；
  2. **当前行未扫过的字**：半透明柔和浅色，一眼看出整句位置；
  3. **非当前行歌词**：更低透明度，并支持可选轻微景深虚化（上下边缘配合 CSS `mask-image` 自然渐隐）。
- **三层排版结构与动效**：每句由上至下依次为 `罗马音/假名 (<rt>)` → `日语原文 (<rb>)` → `中文翻译`，行间距与句间距独立可调；滚动采用阻尼缓动（默认 `CubicOut`，可选 `Spring` 弹性缓动）。

### 6.5 右键中文菜单与设置抽屉

- **右键菜单（对齐 ESLyric 使用习惯）**：
  - 搜索歌词… / 切换候选歌词
  - 注音模式（全标罗马音 / 仅汉字标平假名 / 关闭注音）
  - 罗马音来源（本地引擎生成 / 源自带罗马音）
  - 歌词偏移调整（提前 0.5s / 0.1s、延后 0.1s / 0.5s、重置偏移）
  - 保存歌词（保存到本地目录 / 写入音频标签）
  - 重载歌词 / 复制歌词 / 打开歌词目录
  - 面板外观与设置…（阶段二增加：切换沉浸全屏 / 展开播控模式 / 桌面歌词 / 悬浮歌词）
- **面板设置（抽屉/弹窗，全中文）**：
  - **外观**：字体与字号、注音字号比例、自适应高亮模式（默认开启，也可手动指定高亮/普通/已播放色）、行间距/句间距/边距、歌词渐隐、非当前行轻微景深虚化、高亮行渐大与变粗。
  - **背景**：Apple Music 随专辑流光（默认，支持亮度钳制深度/流光速度/模糊度调节）或纯色/静态模糊封面。
  - **高级与歌词**：滚动动效选择、注音默认模式、普通 LRC 自动拟真扫光开关、罗马音来源偏好、在线音源开关与优先级、后备文本模板。

---

## 7. 工程目录规划与第一阶段验收标准

### 7.1 建议仓库结构

```text
NeoESLyric/
├── CMakeLists.txt                  # x64 MSVC 构建配置 + 打包 .fb2k-component
├── native/                         # C++ foobar2000 宿主层
│   ├── src/
│   │   ├── component_main.cpp      # fb2k 组件声明与生命周期
│   │   ├── ui_dui_panel.cpp        # Default UI 面板入口（第一阶段仅编译 DUI）
│   │   ├── webview_env.cpp         # CoreWebView2Environment 单例
│   │   ├── webview_host.cpp        # 子窗口封装、SetVirtualHostNameToFolderMapping、快捷键透传
│   │   ├── playback_bridge.cpp     # play_callback_static 与封面提取
│   │   ├── lyric_service.cpp       # 本地读取、缓存管理、WinHTTP 多源搜词
│   │   └── settings_store.cpp      # JSON 配置持久化
│   └── third_party/                # foobar2000 SDK / WebView2 SDK / nlohmann_json（阶段一不含 Columns UI SDK）
├── web/                            # 前端渲染层 (TypeScript + Vite)
│   ├── src/
│   │   ├── bridge/                 # C++ <-> WebView2 协议封装
│   │   ├── engine/
│   │   │   ├── clock.ts            # rAF 插值与漂移平滑
│   │   │   ├── parser.ts           # YRC / QRC / 增强 LRC / LRC 解析
│   │   │   └── romaji.worker.ts    # kuromoji + 修正平文式 + RubyCluster 对齐
│   │   ├── ui/                     # 液态玻璃歌词视图、右键菜单、搜词/设置弹窗
│   │   └── styles/
│   └── public/dict/                # 本地离线 kuromoji 词典
└── tests/                          # 解析器、平文式助词规则、词块对齐单元测试
```

### 7.2 隔离测试与第一阶段交付验收清单

> **严格隔离红线**：开发、安装、加载与全部验收测试**必须在独立的原版 foobar2000 x64 便携测试环境中完成**（优先复用 `D:\AiWorkSpace\CodexWorkspace` 下已有的原版测试环境；若无现成环境则自行准备一份独立便携版）。**严禁在测试阶段直接写入或安装到用户日常使用的主力 foobar2000 中**。

1. **构建与隔离安装**：成功编出 `foo_neo_eslyric.fb2k-component`（x64），并在独立原版 foobar2000 2.x x64 便携环境中正常安装、加载并添加到 Default UI 面板，无崩溃无异常。
2. **资源加载合规**：确认前端页面与 `kuromoji` 词典全部通过 `SetVirtualHostNameToFolderMapping` 虚拟主机加载，无 `file://` 加载路径、无 CORS 报错。
3. **离线与缓存**：带内嵌或同目录歌词的歌曲秒开；无本地词的歌曲自动联网搜词并缓存，断网重播同一首歌可离线加载。
4. **日语注音与逐字扫光**：
   - 典型日语测试句（如「一輪の徒花」「願い叶え」「駆け抜けてく」「今日は君へ想いを」）的平文式罗马音、助词 `は→wa / へ→e / を→o` 全部正确；
   - 三种注音模式实时切换无卡顿；
   - 逐字歌词下，上方罗马音与下方日语词块扫光完全同步、无错位。
5. **交互与内存**：
   - 在面板上操作后，foobar2000 播放/暂停等快捷键依然可用；
   - 连续切歌、拖动进度条无内存泄漏或界面假死，外观设置实时生效并持久化。
6. **最终交付**：原版环境全部实测通过后，输出最终 `.fb2k-component` 成品路径，等待用户确认后再安装到主力播放器。
