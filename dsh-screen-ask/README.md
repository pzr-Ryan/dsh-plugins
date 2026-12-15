# dsh-screen-ask

DeepSeek Harness（DSH）桌面端识屏搜索插件：**框选/全屏截取桌面区域 → 本地 OCR 识别文字 → 联网搜索并给出带来源的解答**。识别不到有效文字或文字过少时自动改为图像分析；浮窗空闲后会缩小成星月夜悬浮球，罗小黑趴在球上眨眼/打哈欠。

> 当前版本：`0.1.8`，适配 DSH `^0.3.0-rc.2`，仅支持 Windows 10/11 x64。

## 功能特性

- **桌面识屏**：点击浮窗「选取」或按全局快捷键（默认 `Ctrl+Alt+S`，可在浮窗上直接点击键帽重新录制）后框选区域；也可切换为全屏（光标所在显示器）。
- **本地 OCR**：使用 Windows 自带的 `Windows.Media.Ocr`（默认 `zh-Hans-CN`），对选区做放大/分块/去重后再识别；截图与 OCR 都在本机完成。
- **文字 / 图像 / 综合三种方向**：浮窗上的方向键可选「综合」「文字」「图像」。综合模式下文字为空或字少且无明显含义时，自动把选区截图作为图像发送；文字模式只发 OCR 文本；图像模式只发截图。
- **双搜索渠道**：
  - **DeepSeek 官网（默认）**：走 DeepSeek 官方 Anthropic 兼容接口，由官方模型在一次调用中自行调用服务端 `web_search` 工具搜索并给出答案与来源。
  - **DeepSeek Harness**：先通过 DSH 的搜索能力获取来源，再由模型结合来源作答；也可以改为填写任意 OpenAI 兼容 API 地址、模型与 Key 环境变量直连。
  - 渠道切换键始终显示在浮窗上，只影响下一次提问；渠道失败时不会自动切换或降级，只会提供「重试」与「改用另一渠道」按钮。
- **费用上限**：后台为每个渠道配置输入/输出单价（美元/百万 token）、搜索预留 token、单次搜索费用等；每次提问前按「最大输出 + 搜索预留」做保守预检，超限则完全不发起网络请求；结果卡展示预估/实际费用、上限、币种、搜索次数与模型。
- **罗小黑浮窗与待机悬浮球**：
  - 正常状态是深色胶囊状态栏：头像、选取方式、搜索方向、搜索渠道、快捷键键帽、选取按钮。
  - 长时间未使用后缩成**星月夜圆形悬浮球**，罗小黑正面抱住悬浮球，两只小爪子搭在球上；待机时不定时眨眼或打哈欠。待机悬浮球可**按住拖拽**到桌面任意位置（自动限制在当前显示器工作区内，拖拽松手不会误触唤醒），**点击**悬浮球恢复状态栏。
  - 待机触发时长与待机动画间隔均可在后台设置。
- **后台设置页**：DSH 设置 →「识屏搜索」，可配置各渠道 API 地址、模型、API Key 环境变量名、价格、预算上限、OCR/输出上限、待机时长与动画间隔等；保存即时生效（新请求）。
- **结果卡**：可编辑识别原文（修改后旧答案标记为「基于旧文本」）、复制答案/原文、重新选取、停止、重新解答、打开来源链接；Markdown 经白名单过滤后渲染，链接仅允许 http/https。
- **隐私**：截图、裁剪图与 OCR 文本不落盘持久化；审计日志只记录耗时、token、费用、长度与错误码，不记录 OCR 原文、答案、查询内容或凭据。

## 环境要求

- Windows 10/11 x64（依赖 `Windows.Media.Ocr`、Windows PowerShell 5.1 与 Electron 助手窗口）。
- DSH 桌面端 `0.3.0-rc.2` 或兼容的 `^0.3.0-rc.2` 版本。
- OCR 需系统安装中文 OCR 语言包（本机验证为 `zh-Hans-CN`）。
- 助手进程使用本机 `$DSH_HOME/electron/electron.exe`（DSH 运行时自带的 Electron）。
- DeepSeek 官网渠道需要已登录 DeepSeek 账号，或通过配置的 API Key 环境变量（默认 `DEEPSEEK_API_KEY`）提供凭据；Harness 渠道默认使用当前 DSH 的默认模型与搜索配置。

## 安装

将本仓库克隆到本地后，在 DSH 中安装 `dsh-screen-ask` 子目录（`plugin_manager` 的 `install_bundle`，目录指向 `<仓库路径>/dsh-screen-ask`），或按本地插件方式把它 link 进当前 profile：

```powershell
# 示例：本地开发 profile 目录中用 pnpm link 安装
pnpm add link:<绝对路径>\dsh-plugins\dsh-screen-ask
# 并在 profile 的 package.json / dsh.profile.bundles 中加入 dsh-screen-ask
```

安装后**完全退出并重新启动 DSH** 才会加载插件。

## 使用方法

1. 启动 DSH 后，桌面右下角出现罗小黑浮窗状态栏。
2. 首次使用时进入 **DSH 设置 → 识屏搜索**：
   - 填写所选渠道的输入/输出单价（每百万 token），或关闭「单次费用上限」（默认上限为 `0.05 USD`；未填价格时若开启上限，预检会拒绝执行并提示先配置价格）。
   - 如使用自定义 API 地址，填写 `baseUrl` / `model` 与 API Key 环境变量名（填写的是环境变量名，不是 Key 本身）。
3. 选择选取方式（框选/全屏）、方向（综合/文字/图像）、渠道（DeepSeek 官网/DeepSeek Harness），点击「选取」或按 `Ctrl+Alt+S`。
4. 框选后自动识别并按当前方向发起解答；结果卡会显示识别原文、答案、来源、渠道、模型、费用和搜索次数。
5. 浮窗闲置达到设定时长后缩成星月夜悬浮球；按住悬浮球可拖拽移动位置，点击悬浮球随时恢复成状态栏。

### 浮窗上的快捷键

- 点击快捷键键帽进入录制状态，按任意组合键可重新绑定全局快捷键；若快捷键被系统或其他程序占用，会回滚到原快捷键并提示。

## 后台配置

配置唯一真源为 `$DSH_HOME/screen-ask/budget.json`（Windows 默认 `%USERPROFILE%\.dsh\screen-ask\budget.json`），可在后台设置页修改，也可直接编辑文件（热加载，仅影响之后的新请求）。状态持久化在 `state.json`，审计日志在 `audit.log`。

主要字段：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `defaultEngine` | `official` | 初始搜索渠道：`official`（DeepSeek 官网）/ `harness`（DeepSeek Harness） |
| `limitEnabled` | `true` | 是否启用单次搜索费用上限 |
| `currency` | `USD` | 仅作费用展示的币种标签（不做汇率换算） |
| `maxCostPerSearch` | `0.05` | 单次搜索费用上限 |
| `maxOcrChars` | `1500` | 发送给模型的 OCR 文本最大字符数 |
| `maxAnswerTokens` | `600` | 单次回答最大输出 token |
| `maxSources` | `4` | 最多附带的搜索来源数 |
| `sourceSnippetChars` | `300` | 每条来源摘要字符上限 |
| `idleTimeoutSeconds` | `60` | 浮窗空闲进入待机悬浮球的时长（秒），`0` 表示不进入待机 |
| `idleAnimationIntervalSeconds` | `5` | 待机时眨眼/打哈欠动画的基础间隔（秒），实际触发在基础值附近随机波动（±25%），范围 1–3600 |
| `official.*` | 见默认配置 | 官网渠道的 `baseUrl`、`model`、`apiKeyEnv`、`inputPricePerMillion`、`outputPricePerMillion`、`maxUses`、`searchReserveTokens`、`extraFeePerSearch` |
| `harness.*` | 见默认配置 | Harness 渠道的 `baseUrl`（留空则用 DSH 默认搜索+模型）、`model`、`apiKeyEnv`、`inputPricePerMillion`、`outputPricePerMillion`、`searchReserveTokens`、`searchCostPerSearch` |

- 价格字段为 `null` 表示未配置；开启费用上限且所选渠道价格缺失时，预检直接拒绝（不按 0 元放行）。
- 官网渠道默认端点为 `https://api.deepseek.com/anthropic/v1/messages`，模型默认 `deepseek-v4-flash`，服务端搜索工具为 `web_search_20250305`；可通过 `official.baseUrl` 或环境变量 `DEEPSEEK_SEARCH_BASE_URL` 覆盖。
- 官网渠道凭据优先使用 DSH 已登录的 DeepSeek 账号 token，其次使用 `ctx.credentials` / 环境变量中的 API Key。
- Harness 渠道在 `harness.baseUrl` 留空时使用 `ctx.web.search` 获取来源、`ctx.llm.stream` 生成答案；填写 `harness.baseUrl` 后改为直连 OpenAI 兼容 `/chat/completions` 接口（仍需 DSH 默认模型或 `harness.model` 作为模型名）。

## 费用与隐私说明

- **预检**：官网渠道按 `附加费 + (输入 + 搜索预留 + 输出换算) × 单价` 估算；Harness 渠道按 `单次搜索费 + 输入 × 单价 + 最大输出 × 单价` 估算；超过上限返回 `BUDGET_EXCEEDED`，不发起任何搜索/模型调用。
- **事后核算**：根据响应或流式 usage 计算实际 token 费用，在结果卡展示；实际超限会写入审计并提示。usage 缺失时费用标记为未知，不伪造数值。
- **无自动重试**：不自动重试、不自动切换渠道；手动「重试」或「改用另一渠道」会重新执行预检。
- **截图与 OCR 仅在本地处理**；联网只发送截断后的 OCR 文本/查询词/来源上下文，图像模式下发送压缩后的选区截图。
- 注意：使用 Harness 渠道进行图像分析时，图片会经过 DSH 附件服务，可能按 DSH 的附件存储策略持久化；官网渠道图片直接随本次请求发送。
- 审计字段白名单：`ts`、`requestId`、`engine`、`outcome`、`durationMs`、`textChars`、`queryChars`、`answerChars`、`sourceCount`、`inputTokens`、`outputTokens`、`searchRequests`、`estimated`、`actual`、`limit`、`currency`、`overLimit`、`errorCode`、`confirmRequired`、`model`、`direction` 等，不包含原文、答案、查询或凭据。

## 已知限制

- 仅支持 Windows；V1 不包含 macOS/Linux。
- 框选不能跨显示器；多显示器与混合 DPI 已按物理像素换算实现，但当前机器只在单显示器上实测过。
- UAC/锁屏等安全桌面无法截图；独占全屏或 DRM 受保护内容可能截到黑屏；管理员权限窗口无法被未提权的 DSH 悬浮窗覆盖/截取。
- V1 不持久化 OCR 文本与答案历史。
- 图像分析需要所选渠道的模型支持视觉输入；如 Harness 默认模型不支持图片，会提示切换到官网渠道。

## 目录结构

```
dsh-screen-ask/
├── package.json              # 包元数据、DSH 插件声明、engines.dsh
├── cordis.patch.yml          # bundle 的 loader 补丁
├── README.md
├── assets/                   # 插件图标与原作角色参考素材
├── src/                      # Host 半：配置、预算、渠道、服务、HTTP、助手进程管理
|   ├── config.js             # 默认配置与校验、预检与费用计算
|   ├── service.js            # 请求调度、渠道选择、审计、状态快照
|   ├── official.js           # DeepSeek 官网渠道客户端
|   ├── harness.js            # DeepSeek Harness 渠道（DSH 搜索/模型或直连 API）
|   ├── http.js               # 后台设置页配置 API
|   ├── helper-host.js        # 启动 Electron 助手并双向通信
|   ├── image.js              # 图像数据校验
|   ├── query.js              # OCR 文本清洗与查询词提取
|   ├── audit.js              # 审计日志（不记原文/凭据）
|   └── index.js              # 插件入口
├── helper/                   # Electron 桌面助手
|   ├── main.cjs              # 浮窗/选区遮罩/截屏/OCR/全局快捷键/待机窗口切换
|   ├── preload.cjs           # 安全桥接 API
|   ├── bubble.js / bubble.css / index.html  # 浮窗状态栏与待机悬浮球 UI
|   ├── overlay.html / overlay.js            # 框选遮罩
|   ├── vision.cjs / ocr.ps1                 # 截图评估与 Windows.Media.Ocr
|   ├── idle/                 # 星月夜球 + 罗小黑待机/眨眼/打哈欠帧
|   └── xiaohei.png           # 浮窗头像
├── lib/client.js             # DSH 设置页（识屏搜索配置表单）
├── test/                     # node:test 单元测试（74 项）
├── scripts/                  # 开发/验证脚本与 GitHub 同步脚本
├── design/                   # 设计预览、生成帧脚本与原始素材
└── .gitignore
```

## 设计资源与待机动画

- 最终确认的待机悬浮球样式：`design/preview/idle-ball-style.png`（罗小黑正面抱住星月夜球，两只小爪子搭在球上）。
- 最终确认的打哈欠表情：`design/preview/yawn-candidate-C2-sheet.png`（简化 `> <` 挤眼，嘴巴为纯色翠墨色 `#7AAF99` 圆角三角形）。
- 角色底图由 OpenRouter 的 `qwen/qwen-image-3` 参考原作形象生成，再经本地 Python/Pillow 合成星月夜球、添加表情帧：
  - `design/openrouter-idle/raw/official-hug2.png`：角色底图；
  - `design/openrouter-idle/build-idle-frames.py`：输出 `helper/idle/cat-idle.png`、`cat-blink.png`、`cat-yawn.png`（420×600 透明整帧）。
- 配色：墨黑 `#15171A`、暖纸 `#F6F1E6`、墨线 `#0A0B0C`、苔绿 `#5DBB8E`、湖蓝 `#4A9AB5`、橙 `#F0A35E`、珊瑚红 `#D96B57`；待机嘴巴翠墨色 `#7AAF99`。
- 「罗小黑」角色及相关形象的版权归原作方所有，本项目仅为个人桌面插件中的非官方同人界面素材。

## 开发与测试

```powershell
# 运行单元测试（Node 22+；推荐 Node 24）
$files = Get-ChildItem test -Filter *.test.js | ForEach-Object { $_.FullName }
node --test @files
```

- `scripts/helper-smoke.mjs` 可在不启动 DSH 的情况下单独启动 Electron 助手，验证浮窗、待机动画、拖拽移动与点击恢复（需要本机 `$DSH_HOME/electron/electron.exe`，可用 `DSH_SCREEN_ASK_ELECTRON_PATH` 覆盖；`scripts/mouse-test.ps1 -Action drag` 可自动执行拖拽）。
- 改动源码后，如果是 link 安装进 profile，需**完全退出并重新启动 DSH** 才能加载新代码/新助手资源。

## 同步到 GitHub

本插件托管在 [pzr-Ryan/dsh-plugins](https://github.com/pzr-Ryan/dsh-plugins) 的 `dsh-screen-ask/` 子目录。完成新一轮界面/功能设计后，在插件源码根目录运行同步脚本即可提交到该仓库：

```powershell
node scripts/sync-github.mjs
```

- 脚本通过本机 Git 凭据管理器（`git credential fill`，需本机已保存 GitHub 凭据）或环境变量 `GITHUB_TOKEN` 获取 GitHub 凭据，不会把凭据写入文件或日志。
- 只会上传插件运行代码、测试、脚本以及 `design/` 中确认的预览图和帧生成源文件；本机调试截图 `design/shots/`、临时目录、`node_modules` 等不会上传。
- 未来每轮设计确认后，会同步更新该目录并提交推送。

## License

MIT
