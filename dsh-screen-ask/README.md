# dsh-screen-ask

DeepSeek Harness（DSH）桌面端识屏搜索插件：**框选/全屏截取桌面区域，或在桌面/资源管理器中直接点击本地文件 → 本地 OCR/手写 OCR 回退/文件解析 → 联网搜索并给出带来源的解答**。支持在大屏阅读器中阅读长答案，并可在结果后继续追问；内置 DeepSeek 官网、DeepSeek Harness 渠道，也可自建 Anthropic/OpenAI 兼容搜索渠道。浮窗空闲后会缩小成星月夜悬浮球，罗小黑趴在球上眨眼/打哈欠。

 > 当前版本：`0.6.6`，适配 DSH `^0.3.0-rc.4`，仅支持 Windows 10/11 x64。

## 功能特性

- **桌面识屏**：点击浮窗「选取」或按全局快捷键（默认 `Ctrl+Alt+S`，可在浮窗上直接点击键帽重新录制）后框选区域；也可切换为全屏（光标所在显示器）。
- **点击选取文件读取**：选取方式下拉中的「文件」模式下，点击「选文件」或按当前全局快捷键后，屏幕会出现轻遮罩点击浮层：**直接在桌面或资源管理器里点击要读取的文件即可**（顶部保留「改用系统文件框」兜底和「取消 / Esc」）。浮层只接管这一次点击，不会打开或修改原文件；点击文件夹、快捷方式、虚拟图标、空白处等无效位置时会提示原因并继续等待重新点击；右键或 `Esc` 取消。
  - 选中后自动解析并进入解答流程，支持纯文本/代码/Markdown（自动识别 UTF-8/BOM、UTF-16LE、GBK/GB18030）、`docx`、`xlsx`、`pdf`（逐页渲染后本地 OCR，最多前 `file.maxPdfPages` 页）以及图片（PNG/JPEG 直接复用 OCR 与图像分析，其他图片格式先转换）。
  - 点击位置由一次性运行的本机 PowerShell/C# 解析脚本识别（不常驻后台、不记录键鼠）；文件路径只在本地用于读取，不发送给模型、不写入审计，结果卡仅显示文件名等信息。
  - 旧版 `.doc`/`.xls`/`.ppt` 不支持，请另存为新格式；单个文件大小、文本长度、PDF 页数均有后台限额，解析在本地完成，内容按 `maxOcrChars` 截断后才会发送给模型。
- **本地 OCR 与手写识别回退**：优先使用 Windows 自带的 `Windows.Media.Ocr`（默认 `zh-Hans-CN`），对选区做放大/分块/去重后再识别。当 Windows OCR 未识别到文字、有效字符过少、原有可用性评估建议改用图像、OCR 出错，或识别结果含较多非常用字/明显乱码（按 3500 常用字集合计算罕见字比例）时，自动启用插件内置的本地手写 OCR（PP-OCRv5 移动版中英文检测/识别模型 + ONNX Runtime Web WASM，无需联网）再判断一次。手写 OCR 会自动：估算倾斜角并纠偏（±10° 内）、对侧拍/竖拍/倒置图尝试 ±90°/180° 旋转并按识别质量择优（低文字量或低置信度时触发）；过滤对页/页边孤立碎片，并在检测框未覆盖的空隙中用去点线后的墨迹投影补回漏检行；保守合并检测框并用墨迹投影紧裁每一行（过滤点状横线/小噪点）；用 CTC 前缀束搜索 + 词典/语言模型（内置 jieba 高频词与领域词 `lexicon.txt.gz`）重排候选，对极低置信行尝试二值化/对比度拉伸变体择优；清理多余空格/点号并对常见手写错字做保守纠错、英文行按词间空白补空格。识别出有效文字后直接填入可编辑的「识别原文」并继续按文字解答，文字模式与图像/综合模式规则保持不变。手写识别不新增按钮、模式或快捷键，全程本地运行、没有额外 API 费用；仍无法识别时沿用原提示/图像分析逻辑。小图/合成样张约 0.6–1.2 秒，整页实拍单方向约 4.5–7 秒（侧拍/倒置方向择优约 14–20 秒），首次调用含模型加载约 1–2 秒。在一组 4 张实拍手写页（993 字）基准上，整体准确率由 v0.5.0 的 81.9%（去标点 87.3%）提升到 86.6%（去标点 92.2%）；置信度不等于准确率，识别结果只是辅助，错字仍可在「识别原文」中编辑。
- **文字 / 图像 / 综合三种方向**：浮窗上的方向键可选「综合」「文字」「图像」。综合模式下文字为空或字少且无明显含义时，自动把选区截图作为图像发送；文字模式只发 OCR 文本；图像模式只发截图。
- **短词提问优化**：仅文字截图/文字解答路径下，去除空白标点后有效字符为 1–2 个时，自动补全宽泛语境（如「X 是什么、含义、用途、怎么做」）再搜索，不增加搜索/模型调用次数；综合模式字少且无明显含义时仍按原规则转为图像搜索。文字路径下若搜索未返回来源但模型给出了答案，会标注为基于模型知识回答。
- **搜索渠道**：
  - **DeepSeek 官网（默认）**：走 DeepSeek 官方 Anthropic 兼容接口，由官方模型在一次调用中自行调用服务端 `web_search` 工具搜索并给出答案与来源。
  - **DeepSeek Harness**：先通过 DSH 的搜索能力获取来源，再由模型结合来源作答；也可以改为填写任意 OpenAI 兼容 API 地址、模型与 Key 环境变量直连。
  - **自定义搜索渠道**：在后台设置页「自定义搜索渠道」卡片中新增渠道，填写名称、协议（Anthropic Messages 或 OpenAI 兼容）、API 地址、模型、API Key 环境变量名、输入/输出单价、超时等，最多 20 个；支持启用/停用、编辑、设为默认与删除。浮窗渠道下拉会自动列出全部已启用渠道；自定义渠道密钥只从对应环境变量读取，不回退 DeepSeek 账号或官方 Key，也不会落入日志/审计。
  - 渠道切换键始终显示在浮窗上，只影响下一次提问；渠道失败时不会自动切换或降级，只会提供「重试」与「改用另一渠道」按钮。
- **费用上限**：后台为每个渠道配置输入/输出单价（美元/百万 token）、搜索预留 token、单次搜索费用等；每次提问前按「最大输出 + 搜索预留」做保守预检，超限则完全不发起网络请求；结果卡展示预估/实际费用、上限、币种、搜索次数与模型。
- **大屏阅读**：解答面板顶部标题栏常驻「大屏阅读」入口（生成中也可用），与「识屏解答」收起键 `×` 位于同一行，并在长答案滚动时始终吸顶显示。点击后在同一浮窗窗口内展开阅读器：支持**按住标题栏空白处拖动窗口调整位置**（铺满模式下不可拖动，点击「还原」后恢复拖动；同一运行期间再次打开会沿用上次的舒适窗口位置，还原时也会回到拖动后的位置）、目录跳转、`A−`/`A+` 字号调节、复制全文、铺满屏幕/还原；`Ctrl+Shift+E` 开关（入口按钮悬停提示显示快捷键）、`Esc` 返回浮窗。阅读器不发起网络请求、不产生费用；头部的返回与渠道信息会正确显示自定义渠道名称。
- **结果后追问**：获得答案后，结果卡底部固定显示追问输入条；按 `Enter` 发送、`Shift+Enter` 换行（输入法组合态不会误发送）。每轮追问沿用首轮渠道并重新联网搜索，不重传截图；回答区下方依次追加「追问 N」卡片，发送后自动滚动定位到新问题所在的追问卡片，便于立即查看搜索状态与流式回答。流式输出、完成或展开来源时保持当前阅读位置；超过 2 轮时默认折叠较早轮次，可展开或清空追问。追问轮数与上下文长度受后台配置上限约束。
- **罗小黑浮窗与待机悬浮球**：
  - 正常状态是深色胶囊状态栏：头像、选取方式、搜索方向、搜索渠道、快捷键键帽、选取按钮。
  - 长时间未使用后缩成**星月夜圆形悬浮球**，罗小黑正面抱住悬浮球，两只小爪子搭在球上；待机时不定时眨眼或打哈欠。待机悬浮球可**按住拖拽**到桌面任意位置（自动限制在当前显示器工作区内，拖拽松手不会误触唤醒），**点击**悬浮球恢复状态栏。
  - 待机触发时长与待机动画间隔均可在后台设置。
  - **浮窗自适应**：解答/追问流式输出或打开菜单时按内容同步调整窗口高度（上限 760px；超出时自动压缩卡片滚动区域，不裁切顶部标题与操作条）。框选或选文件后先完成布局再显示浮窗；尺寸按不受待机唤醒缩放动画影响的布局高度计算，避免从待机直接识屏搜索时卡片顶部被裁切。
- **后台设置页**：DSH 设置 →「识屏搜索」，可配置各渠道 API 地址、模型、API Key 环境变量名、价格、自定义渠道、预算上限、OCR/输出上限、文件读取限额、追问限额、待机时长与动画间隔等；保存即时生效（新请求）。
- **来源折叠**：结果与追问中的来源默认收束为一行「来源（N）」，点击展开具体来源卡片（编号、标题、链接、摘要），再次点击收起；主回答与各追问轮次分别记忆展开状态，重新选取或发起新解答后恢复默认收束。
- **参考来源折叠**：回答、追问与大屏阅读正文末尾的「参考来源 / 参考资料 / 参考文献 / References」等段落（只要有 1 条及以上）自动从正文拆出并默认收束为一行「参考来源（N）」，复用「来源（N）」的折叠样式；点击展开/收起，单条同样折叠。主回答、各追问轮次与大屏阅读分别记忆展开状态，重新选取、发起新解答或关闭阅读器后恢复默认折叠；未列条目的普通说明不会误折叠。
 - **结果卡**：可编辑识别原文（修改后旧答案标记为「基于旧文本」）、复制答案/原文、重新选取、停止、重新解答、打开来源链接；答案中的 LaTeX 数学公式（`$...$`、`$$...$$`、`\(...\)`、`\[...\]` 与常见公式环境）由本地离线 KaTeX 自动排版渲染，解析失败时回退为可读文本，不联网、不增加费用；回答还会用通俗中文解释公式中的符号、单位与结论。Markdown 经白名单过滤后渲染，链接仅允许 http/https。
- **隐私**：截图、裁剪图与 OCR 文本不落盘持久化；本地手写识别模型与运行时随插件打包、完全离线运行，不上传图片或识别结果；本地文件仅在内存/临时目录解析并在用后清理，只有截断后的文本或用户选择的图像会发送给所配渠道；点击选取时仅在本机一次性解析点击位置对应的文件路径，不记录路径/文件名；审计日志只记录耗时、token、费用、长度、来源类型与错误码，不记录 OCR 原文、答案、查询内容、文件名或凭据。

## 环境要求

- Windows 10/11 x64（依赖 `Windows.Media.Ocr`、Windows PowerShell 5.1 与 Electron 助手窗口；PDF 解析使用系统自带的 `Windows.Data.Pdf`）。
- DSH 桌面端 `0.3.0-rc.4` 或兼容的 `^0.3.0-rc.4` 版本。
- OCR 需系统安装中文 OCR 语言包（本机验证为 `zh-Hans-CN`）；本地手写 OCR 所需的 ONNX Runtime Web WASM、PP-OCRv5 移动版模型、字典、常用字表与词典 `lexicon.txt.gz` 已随插件打包（位于 `helper/hw-ocr/`，约 34.8 MiB / 36.5 MB），无需额外安装 Python 或 npm 依赖。
- 助手进程使用本机 `$DSH_HOME/electron/electron.exe`（DSH 运行时自带的 Electron）。
- DeepSeek 官网渠道需要已登录 DeepSeek 账号，或通过配置的 API Key 环境变量（默认 `DEEPSEEK_API_KEY`）提供凭据；Harness 渠道默认使用当前 DSH 的默认模型与搜索配置；自定义渠道需要在其配置的 API Key 环境变量中提供密钥（留空环境变量名则不发鉴权头）。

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
   - 需要新搜索渠道时，在「自定义搜索渠道」卡片中新建并启用，可设为默认渠道；自定义渠道密钥需设置在对应环境变量中后重启 DSH/助手。
3. 选择选取方式、方向（综合/文字/图像）、渠道，点击「选取」或按 `Ctrl+Alt+S`：
   - **框选**：拖拽选择桌面区域；**全屏**：识别光标所在显示器的整屏；**文件**：出现点击选取浮层后，直接在桌面或资源管理器里点击文本/文档/PDF/图片文件即可读取并进入解答（顶部可「改用系统文件框」，右键或 `Esc` 取消；点击无效位置会提示后继续选取）。
4. 框选或选文件后自动识别并按当前方向发起解答；结果卡会显示识别原文/文件信息、答案、来源、渠道、模型、费用和搜索次数。
5. 长答案可点击解答面板顶部标题栏中的「大屏阅读」进入阅读器（与收起键同一行并吸顶；支持目录、字号、复制、铺满）；进入后可**按住阅读器标题栏空白处拖动窗口位置**（铺满模式下不可拖动）；也可用 `Ctrl+Shift+E` 开关、`Esc` 返回。
 6. 获得答案后，在结果卡底部追问输入条继续提问（`Enter` 发送、`Shift+Enter` 换行）；每轮沿用首轮渠道并重新搜索，发送后自动滚动到新问题所在的追问卡片。
7. 浮窗闲置达到设定时长后缩成星月夜悬浮球；按住悬浮球可拖拽移动位置，点击悬浮球随时恢复成状态栏。

### 浮窗上的快捷键

- 点击快捷键键帽进入录制状态，按任意组合键可重新绑定全局快捷键；若快捷键被系统或其他程序占用，会回滚到原快捷键并提示。
- 「大屏阅读」入口按钮与阅读器内均支持 `Ctrl+Shift+E` 开关、`Esc` 返回浮窗；追问输入框中 `Enter` 发送、`Shift+Enter` 换行。
- 点击选取文件浮层中：左键点击文件读取，`Esc` 或右键取消，点击顶部按钮可改用系统文件框或取消；无效位置提示后可直接继续点击。

## 后台配置

配置唯一真源为 `$DSH_HOME/screen-ask/budget.json`（Windows 默认 `%USERPROFILE%\.dsh\screen-ask\budget.json`），可在后台设置页修改，也可直接编辑文件（热加载，仅影响之后的新请求）。状态持久化在 `state.json`，审计日志在 `audit.log`。配置版本为 `version: 2`，旧版 `version: 1` 读取时会自动归一化（下次保存写回）。

主要字段：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `defaultEngine` | `official` | 初始搜索渠道；可为已启用的 `official` / `harness` / 任一自定义渠道 id |
| `limitEnabled` | `true` | 是否启用单次搜索费用上限 |
| `currency` | `USD` | 仅作费用展示的币种标签（不做汇率换算） |
| `maxCostPerSearch` | `0.05` | 单次搜索费用上限 |
| `maxOcrChars` | `1500` | 发送给模型的识别文本最大字符数 |
| `maxAnswerTokens` | `600` | 单次回答最大输出 token |
| `maxSources` | `4` | 最多附带的搜索来源数 |
| `sourceSnippetChars` | `300` | 每条来源摘要字符上限 |
| `maxFollowUpChars` | `500` | 单次追问问题字符上限（1–2000） |
| `maxFollowUpContextChars` | `3000` | 追问上下文总字符上限（200–20000）；超出时按固定顺序裁剪较早历史与首轮内容 |
| `maxFollowUpRounds` | `6` | 带入上下文的最近已完成追问轮数上限（1–20） |
| `file.maxFileBytes` | `10485760` | 本地文件大小上限（字节，65536–52428800） |
| `file.maxTextChars` | `20000` | 单个文件解析文本最大字符数（500–50000），发送时还会按 `maxOcrChars` 截断 |
| `file.maxPdfPages` | `5` | PDF 最多读取/OCR 的页数（1–20） |
| `idleTimeoutSeconds` | `60` | 浮窗空闲进入待机悬浮球的时长（秒），`0` 表示不进入待机 |
| `idleAnimationIntervalSeconds` | `5` | 待机时眨眼/打哈欠动画的基础间隔（秒），实际触发在基础值附近随机波动（±25%），范围 1–3600 |
| `official.*` | 见默认配置 | 官网渠道的 `baseUrl`、`model`、`apiKeyEnv`、`inputPricePerMillion`、`outputPricePerMillion`、`maxUses`、`searchReserveTokens`、`extraFeePerSearch` |
| `harness.*` | 见默认配置 | Harness 渠道的 `baseUrl`（留空则用 DSH 默认搜索+模型）、`model`、`apiKeyEnv`、`inputPricePerMillion`、`outputPricePerMillion`、`searchReserveTokens`、`searchCostPerSearch` |
| `customChannels` | `[]` | 自定义渠道数组，最多 20 个；每项含 `id`、`name`、`protocol`（`anthropic`/`openai`）、`enabled`、`baseUrl`、`model`、`apiKeyEnv`、`inputPricePerMillion`、`outputPricePerMillion`、`searchReserveTokens`、`searchCostPerSearch`、`maxUses`、`timeoutMs` |

状态字段（`state.json`）还包括当前选取方式 `mode`（`frame`/`fullscreen`/`file`）、当前渠道 `engine`（可为自定义渠道 id）和大屏阅读字号 `readerFontSize`（13–24，默认 16）。

- 价格字段为 `null` 表示未配置；开启费用上限且所选渠道价格缺失时，预检直接拒绝（不按 0 元放行）。自定义渠道价格按渠道配置必填。
- 官网渠道默认端点为 `https://api.deepseek.com/anthropic/v1/messages`，模型默认 `deepseek-v4-flash`，服务端搜索工具为 `web_search_20250305`；可通过 `official.baseUrl` 或环境变量 `DEEPSEEK_SEARCH_BASE_URL` 覆盖。
- 官网渠道凭据优先使用 DSH 已登录的 DeepSeek 账号 token，其次使用 `ctx.credentials` / 环境变量中的 API Key。
- Harness 渠道在 `harness.baseUrl` 留空时使用 `ctx.web.search` 获取来源、`ctx.llm.stream` 生成答案；填写 `harness.baseUrl` 后改为直连 OpenAI 兼容 `/chat/completions` 接口（仍需 DSH 默认模型或 `harness.model` 作为模型名）。
- 自定义渠道：`anthropic` 协议使用 Anthropic Messages + 服务端 `web_search_20250305`（地址自动补 `/messages`）；`openai` 协议使用 DSH `ctx.web.search` 获取来源 + 自定义 OpenAI 兼容 `/chat/completions`（地址自动补 `/chat/completions`，含必要时的图像分析）。自定义渠道凭据严格只读 `process.env[apiKeyEnv]`，不回退 `DEEPSEEK_API_KEY`、不读 DSH 凭据/账号；`apiKeyEnv` 留空时不发鉴权头。

## 费用与隐私说明

- **预检**：官网渠道与 `anthropic` 自定义渠道按 `附加费 + (输入 + 搜索预留 + 输出换算) × 单价` 估算；Harness 与 `openai` 自定义渠道按 `单次搜索费 + 输入 × 单价 + 最大输出 × 单价` 估算；超过上限返回 `BUDGET_EXCEEDED`，不发起任何搜索/模型调用。
- **事后核算**：根据响应或流式 usage 计算实际 token 费用，在结果卡展示；实际超限会写入审计并提示。usage 缺失时费用标记为未知，不伪造数值。
- **无自动重试**：不自动重试、不自动切换渠道；手动「重试」或「改用另一渠道」会重新执行预检。
- **本地处理**：截图、OCR、文件解析都在本机完成；联网只发送截断后的识别文本/文件文本/查询词/来源上下文，图像模式下发送压缩后的选区截图或文件图像。大屏阅读与追问均不额外读取本地文件或重传截图（追问只发送问题与已有问答上下文并重新联网搜索）。
- 注意：使用 Harness 渠道进行图像分析时，图片会经过 DSH 附件服务，可能按 DSH 的附件存储策略持久化；官网/自定义渠道图片直接随本次请求发送。
- 审计字段白名单：`ts`、`requestId`、`engine`、`outcome`、`durationMs`、`textChars`、`queryChars`、`answerChars`、`sourceCount`、`inputTokens`、`outputTokens`、`searchRequests`、`estimated`、`actual`、`limit`、`currency`、`overLimit`、`errorCode`、`confirmRequired`、`model`、`direction`、`inputKind`、`imageBytes`、`inputSource`、`fileKind`、`threadId`、`isFollowUp`、`followUpRound`、`contextChars`、`historyRounds`、`droppedRounds` 等，不包含原文、答案、查询、文件名或凭据。

## 已知限制

- 仅支持 Windows；不支持 macOS/Linux。
- 框选不能跨显示器；多显示器与混合 DPI 已按物理像素换算实现，但当前机器只在单显示器上实测过。
- 点击选取文件支持 Windows 资源管理器窗口中的文件列表，以及当前可见的桌面图标（需在桌面右键「查看 → 显示桌面图标」开启）；桌面图标被隐藏、第三方文件管理器、开始菜单/搜索建议、压缩包内部或系统文件对话框等位置无法识别，会提示重新点击或改用「系统文件框」。快捷方式、可执行文件与文件夹不读取；解析依赖点击时目标窗口位于最上层，解析脚本单次超时约 8 秒。
- 文件解析支持文本/代码/Markdown、`docx`、`xlsx`、`pdf` 与常见图片；旧版 `.doc`/`.xls`/`.ppt` 以及加密 PDF 不支持，会提示另存或选择其他文件。
- UAC/锁屏等安全桌面无法截图；独占全屏或 DRM 受保护内容可能截到黑屏；管理员权限窗口无法被未提权的 DSH 悬浮窗覆盖/截取。
- 不持久化 OCR 文本、答案历史与追问线程；大屏阅读的字号会保存，阅读位置不保存。
- 图像分析需要所选渠道的模型支持视觉输入；如 Harness 默认模型不支持图片，会提示切换到其他渠道。
- 本地手写 OCR 为离线轻量模型：运行时/模型/词典约 35 MiB（加载约 1–2 秒，运行期内存约增加 100–300 MB），仅作 Windows OCR 不可用或结果明显不可信时的补充判断；侧拍/倒置方向择优需要多次推理，整页耗时可达 14–20 秒。PP-OCRv5 移动版配合束搜索/语言模型重排对工整手写有明显提升，但仍对非常小、密集、潦草的手写、强阴影/折痕/纸面横线、多栏或跨页内容以及手绘图表/公式符号识别有限；置信度不等于准确率，常见错字纠错只覆盖少量高置信词对，未覆盖的错字与数字/单位误差仍可能出现，英文也可能有个别字母错误，请在「识别原文」中编辑后再解答。

## 目录结构

```
dsh-screen-ask/
├── package.json              # 包元数据、DSH 插件声明、engines.dsh
├── cordis.patch.yml          # bundle 的 loader 补丁
├── README.md
├── assets/                   # 插件图标与原作角色参考素材
├── src/                      # Host 半：配置、预算、渠道、服务、HTTP、助手进程管理
|   ├── config.js             # 默认配置与校验、预检与费用计算、追问上下文与提示词
|   ├── channels.js           # 渠道解析/列表/预算口径
|   ├── service.js            # 请求调度、渠道分派、追问线程、审计、状态快照
|   ├── official.js           # DeepSeek 官网渠道客户端
|   ├── harness.js            # DeepSeek Harness 渠道（DSH 搜索/模型或直连 API）
|   ├── custom.js             # 自定义 Anthropic/OpenAI 兼容渠道执行
|   ├── http.js               # 后台设置页配置 API
|   ├── helper-host.js        # 启动 Electron 助手并双向通信
|   ├── image.js              # 图像数据校验
|   ├── query.js              # OCR 文本清洗与查询词提取（含短词语境化）
|   ├── audit.js              # 审计日志（不记原文/凭据）
|   └── index.js              # 插件入口
├── helper/                   # Electron 桌面助手
|   ├── main.cjs              # 浮窗/选区遮罩/截屏/OCR/文件选择/大屏阅读窗口/待机窗口切换与拖拽
|   ├── preload.cjs           # 安全桥接 API
|   ├── bubble.js / bubble.css / index.html  # 浮窗状态栏、大屏阅读器与待机悬浮球 UI
|   ├── reader-model.cjs      # 大屏阅读分块/目录/窗口尺寸计算
|   ├── bubble-layout.cjs     # 浮窗高度与卡片滚动区自适应计算（渲染进程与单测共用）
|   ├── formula.cjs          # 公式解析与可读回退（$ / $$ / \( \) / \[ \] / 常见环境）
|   ├── reference-collapse.cjs # 回答末尾参考来源识别与拆分（折叠渲染与单测共用）
|   ├── vendor/katex/        # 本地离线 KaTeX 运行时、样式与字体（MIT）
|   ├── file-source.cjs       # 本地文件读取与解析（文本/docx/xlsx/pdf/图片）
|   ├── file-pick.cjs        # 点击选取文件：解析脚本输出校验/坐标换算/提示文案/浮层布局
|   ├── filepick.html / filepick.css / filepick.js / filepick-preload.cjs # 点击选取浮层
|   ├── point-resolve.ps1    # 一次性解析点击位置对应文件的 PowerShell/C# 脚本
|   ├── handwriting-ocr.cjs  # 本地手写 OCR 回退：去斜/180°方向/碎片过滤/漏行补检/束搜索+词典重排/纠错
|   ├── hw-ocr/              # 打包的 ONNX Runtime Web WASM 运行时、PP-OCRv5 移动版模型/字典、常用字表与词典（离线）
|   ├── overlay.html / overlay.js            # 框选遮罩
|   ├── vision.cjs / ocr.ps1                 # 截图评估与 Windows.Media.Ocr
|   ├── pdf-render.ps1 / image-convert.ps1   # PDF 页渲染与图片格式转换
|   ├── idle/                 # 星月夜球 + 罗小黑待机/眨眼/打哈欠帧
|   └── xiaohei.png           # 浮窗头像
├── lib/client.js             # DSH 设置页（识屏搜索配置表单，含自定义渠道卡片）
 ├── test/                     # node:test 单元测试（218 项）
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
 # 运行单元测试（Node 22+；推荐 Node 24），共 218 项
$files = Get-ChildItem test -Filter *.test.js | ForEach-Object { $_.FullName }
node --test @files
```

- `scripts/helper-smoke.mjs` 可在不启动 DSH 的情况下单独启动 Electron 助手，验证浮窗、待机动画、拖拽移动与点击恢复（需要本机 `$DSH_HOME/electron/electron.exe`，可用 `DSH_SCREEN_ASK_ELECTRON_PATH` 覆盖；`scripts/mouse-test.ps1 -Action drag` 可自动执行拖拽）。
- `test/file-pick.test.js` 覆盖点击选取解析输出的 JSON 校验/失败原因映射、坐标换算、多显示器浮层范围与提示条布局；`helper/point-resolve.ps1` 的文件解析依赖 Windows 资源管理器与桌面 Shell，需在真实 Windows 会话中验证。
- `test/bubble-layout.test.js` 覆盖浮窗高度夹取、卡片滚动区自动压缩上限、追问新问题自动滚动定位计算，以及渲染层按未受 transform 影响的布局高度同步 resize、隐藏时先布局再显示、主进程去重 setBounds 等关键回归约束。
 - `test/formula.test.js` 覆盖行内/独立公式与常见环境解析、货币符号防误判、解析失败可读回退、大屏阅读分块对公式块的保护，以及各渠道回答/追问提示词中的公式规范。
- `test/handwriting-ocr.test.js` 覆盖手写回退触发条件（含乱码罕见字比例）、资源完整性（含 `lexicon.txt.gz`）、尺寸规整、检测连通域/保守合并/行排序、CTC 贪心/前缀束搜索、词典语言模型重排、英文分词、裁剪、倾斜/90°/180°旋转/方向检测、页面碎片过滤、漏行补检、行框紧裁、对比度/二值化变体、后处理纠错；真实模型推理需在 Electron 主进程中调用 `helper/handwriting-ocr.cjs`（约 35 MiB 资源随插件一起分发）。
- `test/reference-collapse.test.js` 覆盖末尾参考来源识别的多种标题/列表/链接形式（含单条与同一行多链接）、普通说明与代码围栏不误拆，以及浮窗、追问与大屏阅读的折叠渲染接线和状态重置回归。
- 改动源码后，如果是 link 安装进 profile，需**完全退出并重新启动 DSH** 才能加载新代码/新助手资源。

## 同步到 GitHub

本插件托管在 [pzr-Ryan/dsh-plugins](https://github.com/pzr-Ryan/dsh-plugins) 的 `dsh-screen-ask/` 子目录。完成新一轮界面/功能设计后，在插件源码根目录运行同步脚本即可提交到该仓库：

```powershell
node scripts/sync-github.mjs
```

- 脚本通过本机 Git 凭据管理器（`git credential fill`，需本机已保存 GitHub 凭据）或环境变量 `GITHUB_TOKEN` 获取 GitHub 凭据，不会把凭据写入文件或日志。
- 只会上传插件运行代码、测试、脚本以及 `design/` 中确认的预览图和帧生成源文件；本机调试截图 `design/shots/`、临时目录、`node_modules` 等不会上传。
- 未来每轮设计确认后，会同步更新该目录并提交推送。

## 更新记录

### 0.6.6

- 回答、追问与大屏阅读正文末尾的「参考来源」段落改为默认折叠：只要有 1 条及以上（单条同样折叠）就收束为一行「参考来源（N）」，点击展开/收起；复用现有「来源（N）」的折叠行样式，主回答、各追问轮次与大屏阅读分别记忆展开状态。
- 新增 `helper/reference-collapse.cjs` 识别末尾参考来源标题与条目（支持 Markdown 标题、粗体、冒号、英文 Sources/References、单行多链接等），正文其余部分与大屏阅读分块不包含参考来源；预览图与单测同步更新（共 218 项）。

### 0.6.5

- 优化追问体验：发送新追问后自动将结果面板滚动定位到新问题所在的「追问 N」卡片，立即显示搜索状态与流式回答；追问流式输出、完成、展开来源等重绘保持当前阅读位置，不再跳回顶部；重新选取/重新解答仍回到顶部。
- `helper/bubble-layout.cjs` 新增 `scrollTopForReveal` 计算卡片在吸顶标题栏下方的定位位置；`test/bubble-layout.test.js` 增加滚动定位与渲染接线回归用例（共 211 项）。

### 0.6.4

 - 回答、追问与大屏阅读支持本地离线 LaTeX 公式排版：支持 `$...$`、`$$...$$`、`\(...\)`、`\[...\]` 与常见公式环境，使用随插件打包的 KaTeX 0.16.22 渲染，不联网、无额外 API 费用；公式解析失败时回退为可读文本（如 `\frac{\alpha}{2}` → `α/2`），不显示难懂的 TeX 源码。
 - 调整各渠道回答与追问提示词：公式用标准 LaTeX 书写，并用通俗中文说明符号含义、单位与结论；大屏阅读分块会保护公式块，避免被截断。
 - 新增 `test/formula.test.js` 覆盖公式解析、货币符号防误判、可读回退、大屏分块保护与提示词约束。

### 0.6.3

- 修复从待机悬浮球状态直接通过全局快捷键识屏搜索时，结果卡顶部（标题栏与识别原文上部）被裁切的问题：待机唤醒时 `#stack` 有 `scale(0.55→1)` 过渡，`resizeNow()` 改用 `offsetHeight` 量取未受 CSS transform 影响的布局高度，窗口不再被设成缩放后的错误高度。
- 同步适配 DSH `^0.3.0-rc.4` 元数据，并补充对应回归断言。

### 0.6.2

- 优化识屏解答全流程的浮窗高度自适应：渲染层改为同步测量并调整窗口高度（不再依赖 `requestAnimationFrame`），流式输出、追问和菜单展开时卡片始终完整显示；内容超过窗口上限 760px 时自动压缩卡片滚动区域并保持顶部标题/操作条可见。
- 框选或选文件完成识别后，先在隐藏状态完成结果布局与窗口调整，再由渲染层通知主进程显示浮窗（400ms 兜底），避免结果返回或解答期间短暂裁切卡片。
- 浮窗尺寸 IPC 改为同步确认、跳过相同 bounds 的重复 `setBounds`，并加入 `ResizeObserver` 兜底，减少布局与窗口尺寸不同步的闪烁。

### 0.6.1

- 适配 DSH `0.3.0-rc.3`：`engines.dsh` 与 DSH 相关 `peerDependencies` 更新为 `^0.3.0-rc.3`。
- 修复 Harness 渠道调用 `ctx.web.search` 时取消信号未传给第二个参数的问题（同时保留请求对象上的 `signal` 以兼容旧版 DSH）。

## License

MIT
