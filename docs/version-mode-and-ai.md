# 命令版本模式 与 AI 助手（DeepSeek）说明

本文档对应 **命令助手 Reforged 0.4.0**，记录两项新功能的设计、使用方法与开发维护流程。

---

## 一、命令版本模式

### 1. 它解决什么问题

Minecraft 基岩版在 2026 年改用年份版本号（26.x），命令与 ID 表持续变化：26.x 新增了 `packstack`、`permission`、`party` 等命令以及 `time of`、`time pause/resume`、`camera fov_*` 等语法，同时新增了大量方块 / 物品 / 实体 ID。

命令助手现在内置 **多版本命令库**，可以在不同「指令模式」间切换：

| 模式 | 覆盖版本 | 内容 |
| --- | --- | --- |
| `26.70` · 至深寒意 | 基岩版 26.70 / 26.71（2026-12） | 在 1.21 手写库的基础上，由 CHelper 1.26.70.26 数据自动补齐 26.x 新命令、新语法与 ID 表 |
| `1.21` · 棘巧试炼 | 基岩版 1.21.x（1.21.0 – 1.21.132） | 0.3.0 时代的经典命令库快照（修正了 4 处参数定义） |
| `自动` | 跟随检测到的游戏版本 | 游戏版本 `1.21.x` → `1.21`；`1.26.x` / `26.x` / 更高 → `26.70`；无法识别时用最新 |

> 版本库文件：
> - `ca/modules/builtinLibrarys/default.json`（26.70）
> - `ca/modules/builtinLibrarys/versions/1.21.json`（1.21 经典，带 `versionInfo`）

### 2. 使用方法

`设置 → 智能补全 → 命令版本模式`（也可从该设置项直接进入选择器）：

- **自动（跟随游戏版本）**：默认。根据命令助手检测到的 Minecraft 版本自动选择库。
- **26.70 · 至深寒意**：最新命令库，适合 26.x 正式版 / 测试版的玩家。
- **1.21 · 棘巧试炼**：1.21.x 时代命令库，适合旧版本游戏或服务器。
- **自定义命令库（拓展包）…**：进入拓展包管理页，加载自定义命令库（与原有拓展包机制一致）。

切换后：
1. `CA.Library.applyVersionMode()` 把内置库 `inner["default"]` 指向对应版本并清理库缓存；
2. 重新执行 `CA.Library.initLibrary()`；
3. 自动重新解析输入框里的命令（内置解析器刷新补全/高亮；CHelper 引擎刷新查询）。

**与「内核版本」的区别**：`设置 → 智能补全 → 内核版本` 是 CHelper 原生引擎（Alpha）使用的 cpack 资源（正式版/测试版/网易版 × 原版/实验性），只在启用 CHelper 引擎时生效；「命令版本模式」控制的是内置解析器（也是默认引擎）加载的内置命令库，与拓展包、CHelper 引擎互不影响。

### 3. 自动识别规则

`CA.Library.pickVersionForGame(versionString)`：

| 检测到的版本字符串 | 选中的模式 |
| --- | --- |
| `1.21` / `1.21.132` / `1.21.100.25` | `1.21` |
| `1.26.60.4` / `26.60` / `26.71` / `27.0` | `26.70` |
| `*`、空、无法解析 | 最新（`versionPackOrder[0]`） |

游戏版本来自 `getMinecraftVersion()`（`NeteaseAdapter` 读取当前安装的 Minecraft 包版本；无法读取时返回 `*`）。

### 4. 扩展方式

- **追加/覆盖命令**：用命令助手已有的拓展包（`Library`）机制即可；拓展包仍会叠加在当前版本库之上。
- **新增一个版本档**：把新的命令库 JSON 加入 `builtinData.js` 的 `CA.Library.versionPacks` 与 `versionPackOrder`，并设置 `versionInfo`（`mode` / `shortName` / `mcName` / `description` / `updatedAt`）。`CA.Library.versionPackList()` 会自动纳入设置页的选择器。

---

## 二、AI 助手（DeepSeek）

### 1. 功能

| 场景 | 行为 |
| --- | --- |
| **生成指令** | 用户用自然语言描述需求（如「给自己一把锋利 5 的钻石剑」），AI 返回可直接执行的基岩版指令与简短说明 |
| **报错纠错** | 输入框里已有命令时，点「纠错当前命令」或把命令粘进对话框：AI 列出问题（`issues`）并给出修正命令 |
| **反问澄清** | 需求缺少关键信息（目标、坐标、效果名、数量等）时，AI 返回一个简短的澄清问题与 2–4 个可点选选项，用户点选项即可继续对话 |
| **自由问答** | 解释命令作用、比较写法等纯问答，不返回新命令 |

AI 的回复**不会自动修改输入框**；返回命令时会显示 `插入输入框` / `复制指令` 按钮，点击消息气泡也会弹出操作菜单（插入、复制、复制全部）。澄清问题的选项以按钮形式直接显示在气泡下方。

### 2. 入口

- 输入栏 **AI** 按钮（可在 `设置 → AI 助手 → 输入栏显示 AI 按钮` 隐藏）
- 主菜单（`CA` → `AI 助手（DeepSeek）`）
- `/help` 菜单 → `AI 助手`
- AI 面板的状态行支持点击 → 快速进入 AI 设置

### 3. 配置（设置 → AI 助手）

| 项 | 说明 |
| --- | --- |
| API Key | DeepSeek 开放平台（platform.deepseek.com）创建的 `sk-…` 密钥；输入框为密码形式，仅保存在本机 `xero_commandassist*.dat` 配置中 |
| 模型 | `deepseek-chat`（默认，速度快）或 `deepseek-reasoner`（深度思考） |
| API 地址 | 默认 `https://api.deepseek.com`，可改为兼容 OpenAI Chat Completions 的代理地址（自动补全 `/chat/completions`） |
| 随请求发送上下文 | 是否附带当前命令版本、输入框内容、内置解析器提示与可用指令列表（默认开） |
| 测试连接 | 发送一条极短的请求，验证 Key/地址/模型可用 |
| 输入栏显示 AI 按钮 | 控制输入栏 `AI` 按钮的显示 |

### 4. 请求与响应协议

请求：`POST {baseUrl}/chat/completions`，`Authorization: Bearer <key>`，`Content-Type: application/json; charset=utf-8`：

```json
{
  "model": "deepseek-chat",
  "messages": [
    { "role": "system", "content": "…角色、当前版本、可用指令、基岩版语法要点、JSON 输出要求…" },
    { "role": "user", "content": "场景：生成指令\n输入框中的命令：…\n解析器提示：…\n用户输入：…" }
  ],
  "temperature": 0.2,
  "max_tokens": 1024,
  "stream": false
}
```

系统提示词要求模型只输出一个 JSON 对象：

```json
{
  "action": "command | question | answer",
  "command": "完整指令（action=command，以 / 开头）",
  "commands": ["备选指令"],
  "explanation": "简短中文说明",
  "question": "澄清问题（action=question）",
  "options": ["选项1", "选项2"],
  "issues": ["发现的问题（纠错时）"]
}
```

`CA.AI.parseResponse()` 做了充分容错：整体 JSON、` ```json ` 代码块、前后夹带说明文字的 JSON、纯文本指令、纯文本回答均可解析；缺少 `action` 时按字段推断；命令缺少 `/` 时自动补齐。所有请求在后台线程执行（`Threads.run` → `G.ui` 回到主线程），网络/HTTP 错误被映射为中文提示（401 Key 无效、402 余额不足、429 限流、超时、UnknownHost 等）。

### 5. 多轮对话

- 对话记录保存在 `CA.AI.history`（最近 16 条），同一面板内连续提问会携带历史消息；
- 历史消息只保留原始文本与模型原始回复，系统提示词每轮重新生成（包含最新的版本模式与解析器提示）；
- 关闭面板不会丢历史，下次打开会恢复显示；「清空对话」清空历史；
- 请求失败时会回滚本轮用户消息，避免污染上下文。

### 6. 隐私与安全

- API Key 保存在本机配置中（`xero_commandassist.dat`）；**导出设置**时会一并导出，分享配置前请先清除；
- 发送的内容：用户输入、开启上下文时的输入框命令 / 版本模式 / 可用指令名 / 内置解析器最后一行提示；不发送历史命令与收藏；
- AI 生成的指令可能有误，重要指令请在游戏内验证。

### 7. 代码结构

| 文件 | 职责 |
| --- | --- |
| `ca/modules/CA.AI.js` | 全部 AI 逻辑：配置、提示词、请求构造、`java.net.HttpURLConnection` 调用、响应解析、错误映射、聊天面板 UI、设置项 |
| `ca/modules/CA.Library.js` | 版本模式（`resolveVersionMode` / `pickVersionForGame` / `applyVersionMode` / `versionModeName` …），`initLibrary()` 开头应用版本模式 |
| `ca/modules/builtinData.js` | 注册 `CA.Library.versionPacks`（26.70 / 1.21）与 `versionPackOrder` |
| `ca/modules/CA.js` | 设置项「命令版本模式」「AI 助手」、`setCommandVersionMode` / `showCommandVersionChooser` / `showAISettings`、输入栏 AI 按钮、主菜单入口、`AI: Loader.fromFile("CA.AI.js")` |
| `ca/modules/CA.IntelliSense.js` | `/help` 菜单加入「AI 助手」 |
| `ca/tools/lib/chelper-to-ca.mjs` | CHelper 命令定义 → 命令助手命令定义的转换库（生成器与测试共用） |

纯逻辑方法（`parseResponse` / `buildRequest` / `buildSystemPrompt` / `formatReply` / `parseApiError` / `request` / `pickVersionForGame` 等）不依赖 Android，已用 Node 单测覆盖（见 `ca/tools/tests/`）。

---

## 三、命令库更新流程

26.70 命令库由脚本生成，可重复执行：

```bash
cd ca
npm run library:build      # build-library-26.mjs + build-states-26.mjs
npm run test:library       # 结构校验
npm test                   # 全部单测
```

### 生成器做了什么

1. **枚举（ID 表）**：以 1.21 旧库为底，与 CHelper 的 `id/*.json` 取并集（旧键保留，新翻译覆盖旧翻译）。
   - `entity` 同时写入无前缀与 `minecraft:` 前缀两个别名；
   - `gamerule_bool` / `gamerule_int` 统一小写键；
   - `lootTable` 去掉 CHelper 数据自带的引号；
   - 新增 `controlScheme`、`music` 两个枚举；`structure` 并入 `location`。
2. **命令**：
   - 旧库命令的手写描述、提示与语法全部保留；
   - 对每个命令逐条解析 CHelper 的 `syntax` 行，转成 CA 的 `patterns`，**按签名去重**后只追加旧库没有的新语法；
   - 新命令（`packstack`、`permission`、`party`）整条转换；`name` 数组中的其他名字（如 `ops`）生成别名；
   - 人工核对后跳过与旧库等价的写法（`SKIP_NEW_PATTERNS`，目前仅 `reload`）。
3. **参数类型映射**（`tools/lib/chelper-to-ca.mjs`）：

| CHelper 节点 | 命令助手参数 |
| --- | --- |
| `TEXT` | `plain`（带可选标记时 `optional: true`） |
| `TARGET_SELECTOR` | `selector` |
| `POSITION` | `position` |
| `INTEGER` | `min >= 0` → `uint`，否则 `int` |
| `FLOAT` / `RELATIVE_FLOAT` | `float` / `relative` |
| `BOOLEAN` | 内联 `enum`（true/false，描述取 descriptionTrue/False） |
| `BLOCK` | `string`（suggestion `block`）+ `status`（subject `block`，可选）；`nodeBlockType=1` 时只生成前者 |
| `ITEM` | 按 `nodeItemType` 拆成物品 + 数量/数据值 + 物品组件（`ITEM_CLEAR` 为 物品+数据值+数量） |
| `STRING` | `string`；可含空格且位于末位时为 `text` |
| `NORMAL_ID` / `NAMESPACE_ID` | 有 `contents`：`ignoreError` 或含 `<tool>` 写法时 `string` + 内联 suggestion，否则内联 `enum`；无 `contents` 时 `string` + 枚举 suggestion（key 来自 `node.key` / `id` / 占位名映射，且必须存在于生成后的枚举表） |
| `INTEGER_WITH_UNIT` | `custom`（带 `D/S/T` 单位的正则） |
| `JSON` | `key=rawtext` → `jsonPro`（schema `rawtext`），否则 `json` |
| `COMMAND_NAME` | 内联 `enum`（全部指令名） |
| `COMMAND` | `command` |

   CHelper 的复合节点键（如 `"<tileName: Block>|<tileName: Block> <blockStates: block states>"`）由 `matchNodeSequence()` 处理：识别到 `BLOCK` / `ITEM` 时连带消费后续占位符，避免重复生成参数。
4. **方块状态包**（`build-states-26.mjs`）：属性集合与旧分组相同的方块直接并入 `context`；不同的新建分组，schema 优先借用旧包同名属性，其次用 CHelper 的属性说明构造。193 个新方块中 183 个并入已有分组、10 个新建分组。
5. **旧库兼容性修正**：旧库有 4 处 `type:"enum"` 但缺少 `list`（只有 `suggestion`）的参数定义，生成时提升为 `list`，避免补全器枚举分支抛异常。

### 升级到更新的游戏版本

1. 从 CHelper 仓库（或 `CHelper-Release` 的 APK `assets/cpack/*.cpack` 对应数据）获取新的 `CHelper-Resource/resources/<release|beta>/vanilla/{command,id,manifest.json}`；
2. 放入 `ca/tools/chelper/<新目录>/`，依赖的 `tools/chelper/beta-26.70.26/` 仍在（如需替换，同步改 `build-library-26.mjs` 顶部的 `CH_DIR` 与 `CHelper 数据版本` 文案）；
3. `node tools/build-library-26.mjs` 重新生成 `default.json` 与报告（`tools/last-build-report.json`）；
4. `node tools/validate-library.mjs` 与 `npm test` 通过后，按需更新 `versionInfo`（`mcVersion` / `mcName` / `updatedAt`）与包内文档。

---

## 四、构建与测试

```bash
# 单元测试（Node 22）
cd ca && npm test

# JS 构建（在 ca/ 下）
node ../cabuildtools/main.js buildSnapshot    # 快照版 .lib → build/dist/
node ../cabuildtools/main.js buildRelease     # 正式版 .js（内嵌压缩源码的壳）→ build/dist/

# Android 资源与 APK（需要 JDK 17 + Android SDK platform-32 / build-tools 32.0.0）
# 1) 准备 ca/config/sign.toml（照 sign.toml.example）与 cadroid 的 CHelper 资源（.so / cpack / old2new / rawtext）
node ../cabuildtools/main.js shellPrepareDebug   # 生成 cadroid/app/src/main/assets/script.js（gzip）
cd ../cadroid && ./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleRelease                       # app/build/outputs/apk/release/app-release-unsigned.apk
```

Web 调试版：`cd ca-web && npm install && npm run dev`（修改 `ca/modules` 后需把最新 `ca/build/outputs/snapshotSource/main.js` 复制为 `ca-web/src/ca-built.js`，并同步 `ca-web/public/ca-json/builtinLibrarys/` 下的 JSON 副本）。

> 注：`cadroid/app/src/main/jniLibs/`、`assets/cpack/`、`assets/old2new/`、`assets/rawtext/` 与 `assets/script.js` 都被 `.gitignore` 忽略，需要按 `cadroid/app/build.gradle` 中 `checkCHelperAssets` 的提示自行准备（0.4.0 的验证构建使用了 CHelper 26.3.0 发布 APK 中的资源）。
