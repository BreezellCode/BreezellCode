# Agent Bridge

把你自己安装、自己登录的 Claude Code 和 Antigravity CLI 连接到 Breezell。

因为 Anthropic 的规定，其他应用程序不能替你登录 Claude 账号，Breezell 也遵守这项规定，所以不会直接替你登录：请你自行安装 Claude Code，在 Claude Code 中登录账号，再由 Breezell 连接使用。

## 需要什么

- 比 1.4.64 新的 Breezell。较旧的版本无法安装。
- 这台电脑上的 Claude Code（Windows 上可以装在 Windows 或 WSL 里），用你自己的账号或 API 密钥登录；或是用你的 Google 账号登录的 Antigravity CLI（见下方 Antigravity CLI）。
- 登录的 Breezell 账号，不需要付费套餐。

## 如何连接

1. 在这台电脑上安装 Claude Code。
2. 在终端执行 `claude` 并登录账号（如果没有询问，输入 `/login`）。
3. 在 Breezell 中打开 Box › 模型 › 账号登录，选择 Claude Code 卡片。
4. 开启“连接 Claude Code”，阅读弹出的说明。同意即表示你会遵守 Anthropic 的相关规定，并同意 Breezell 使用 Claude Code 报告的连接状态与账号信息。

会在哪里找：macOS 和 Linux 上，会找原生安装程序、Homebrew、npm 或系统软件包放置 `claude` 的位置。Windows 上会先找 Windows，再找 WSL；在 WSL 中打开的窗口，会优先使用该发行版里的 Claude Code。页面会显示连接的是哪一个。

可以工作的文件夹：这台电脑的文件夹，以及 WSL 窗口中的文件夹（给该发行版里的 Claude Code）。用 SSH 连回同一个 WSL 发行版的窗口（WSL 里的 SSH 服务器，经由 localhost 连接）也可以：插件会先确认该主机的机器标识和这个发行版的相同，Claude Code 才会在里面工作。在其他 SSH 远程主机、隧道和开发容器中，只要 Breezell 提供远程工具（1.4.7 及以上），代理就能通过 Breezell 的 `run_script`、语言工具、`edit_file`、`write_to_file` 和 `run_terminal_cmd` 直接操作远程工作区；在没有远程工具的旧版 Breezell 中，对话会提示无法访问。

之后页面会显示“已连接”与你的电子邮件、组织、订阅等级、登录方式和 Claude Code 版本，并用进度条显示每一项用量限制（当前会话与本周）以及重置时间（换算成你电脑的时间），或显示未连接的原因。“重新检查”会再询问 Claude Code 一次；回到 Breezell 时也会自动重新检查。

## 在 Breezell 中和 Claude Code 对话

Claude Code 连接后，它的模型会出现在对话的模型菜单中，位于「账号直登 › Claude Code」：就是 Claude Code 自己的模型菜单提供的那些，并标出版本（Opus 5.5、Opus 4.8、Sonnet 4.6 等）。选一个就能像使用其他模型一样对话：

- Claude Code 会在这个对话的项目中工作：以项目文件夹为工作目录，窗口中的其他文件夹也一并开放给它（`--add-dir`），并在同一个对话中接着上次继续。没有打开文件夹的窗口中，它会在插件自己的一个空文件夹中工作。
- 思考强度可以在模型菜单中按模型调整，选项就是该模型支持的等级；没有调整时使用 Claude Code 自己的默认值。
- 你附上的内容会随消息一起发送：粘贴的图片和 PDF 原样发给它，从资源管理器拖进来的文件和文件夹给路径，选中的代码连同行号，问题、终端输出和引用的消息则以文字发送。
- 你选的对话模式对它同样有效。计划：它用自己的规划模式拟计划，不改任何东西，计划会显示成 Breezell 的计划卡，可以直接修改；点「执行」后切到代理模式由它照做。纠缠（也可直接在模式菜单选择「纠缠模式（Agent Bridge）」或输入 `/entanglement`）：运行插件原生的因果验证状态机（`CausalRuntime v2`，在聊天流渲染 `update_causal_trace` 因果卡片，并实时同步聊天顶部浮动仪表盘与 **Box › 纠缠仪表盘** 空间）。分析：它只读和回答。聊天：它只回答。分析和聊天模式下，它不会改文件，也不会执行命令。
- 中途插话智能续跑与任务栈保护（`agentBridge.taskContinuity.enabled`，默认开启）：当主任务正在执行或未完成时，如果你中途插话要求旁路检查（例如「检查一下语法」「跑一下 lint」）或补充局部要求（「顺便支持暗色主题」），代理会先执行检查并给出简明中间报告，随后在同一回合自动接着推进未完成的主任务，不会把原任务目标冲掉或检查完直接停工；当你明确表示取消或切换任务（「停，别写这个了，改做…」）时则会干净切换。
- IDE 与 Agent 面板按需 5h / 7d 额度展示（`agentBridge.usageBar.display`，默认 `statusBarOnly`，仅在选中 Antigravity CLI / Gemini CLI 模型时显示）：除 IDE 右下角状态栏与纠缠顶栏双进度胶囊外，随时点击输入框工具栏脉冲图标或输入 `/usage` 即可在输入框上方展开完整多模型组详细额度面板（并同步显示在 **Box › 纠缠仪表盘 › 额度与状态** 页）。
- 在上下文圆环点「手动压缩」，会由 Claude Code 压缩它自己的上下文（它的 /compact），对话在同一个会话里接着进行。它自己因为上下文满了而压缩时，对话中同样会显示「Condensing」。
- 对话框下方的上下文圆环会显示对话占了它模型多少上下文，Box › Token 消耗会按模型列出它的请求，每条回复也会附上 token 用量。
- 你在 Breezell 配置的 MCP 服务器，Claude Code 也能用，由 Breezell 用它自己的连接执行（已登录的服务器、Claude Code 在 WSL 里而服务器在 Windows 上，也都能用）。在 Breezell 关掉某个服务器或工具，Claude Code 那边也跟着关；计划和聊天模式不使用；按「自动批准 MCP 工具」决定是否询问；每次调用都显示成该服务器的 Breezell MCP 步骤。插件页面上的「使用 Claude Code 自己配置的 MCP 服务器」（默认开启）决定是否保留 Claude Code 自己的服务器：它的配置、它的插件、你在 claude.ai 的连接器。
- 它问你问题时，会显示 Breezell 的提问卡，列出问题和选项（也可以自己填答案）；即使开了自动批准，也会等你回答。
- 读取和搜索文件、抓取网页、网页搜索都不再询问，和 Breezell 自己的模型一样。它自己的 MCP 工具按「自动批准 MCP 工具」的设置。
- 它的回复、思考，以及读取或修改的每个文件、运行的每个命令，都会实时显示在对话中。
- Claude Code 改文件和运行命令，和 Breezell 自己的一样要经过批准：由 Breezell 的批准卡片问你，或由你的设置决定（“自动批准编辑”“自动批准终端”、命令卡片上的 Always allow）。它的其他工具，Claude Code 自己的设置已允许的，会像在终端中一样直接执行，其余由 Breezell 的批准卡片询问（“自动批准 MCP 工具”）。
- 在这些对话中，Claude Code 自己的 Bash、Monitor、Edit 和 Write 会关闭：它只通过 Breezell 运行命令和修改文件。计划模式下，它自己的规划模式只让 Edit 和 Write 写它的计划文件。读文件、搜索、上网等其他工具仍是它自己的。
- Claude Code 的每个操作都以 Breezell 原生的方式显示：读文件、修改（含差异）、新文件、命令、搜索、待办清单。
- Claude Code 开的每个子代理，都会像 Breezell 的子代理一样有自己的页面：它的任务、做了什么、它的报告。对话中的子代理行会显示它当前的步骤，点名称即可打开那一页；在那里按停止，只会停止这个子代理。插件页面上的「子代理使用这个对话的模型」（默认开启）开启时，每个子代理都使用你为这个对话选的模型和思考强度；关闭时，由 Claude Code 自己为子代理选模型（有时会用较便宜的模型，用掉的方案额度较少），子代理行会显示它实际使用的模型。
- 按「停止」会停止 Claude Code。
- 在其他模型回答过的对话中，或你修改了之前的消息之后，Claude Code 会收到它还没看过的内容。
- 对模型的请求中途失败时（连接中断、API 繁忙、被限流，或回复 4 分钟都没有动静），会按 Breezell 自己的方式处理：显示重新连接的倒计时，Claude Code 会在同一个会话从中断处继续，重试次数按 Box › 网络与对话 的设置。在错误上点「重试」也一样。
- 你在 Breezell 为这个项目设的规则（项目的 `.breezell/rules/breezell.md`，没有的话用你的全局规则，加上适用于 Claude 的插件规则），会在对话开始时交给 Claude Code 一次，和它的 CLAUDE.md 一样作为固定指示，不会每条消息重复发送。规则改了，会在你的下一条消息告诉 Claude Code 一次。每个项目用自己的规则。开启「跨代理共享技能（智能软链接）」（`agentBridge.sharedSkills`，默认开启）后，`.breezell/skills`、`.claude/skills`、`.agents/skills` 与全局技能文件夹中的技能会在插件自己的存储目录中通过目录软链接跨 Claude Code 与 Antigravity CLI 共享，不会改动你的项目或全局配置。
- Breezell 的记忆会随你的消息发送（消息的记忆行会显示是哪几条），完成的回合也会像 Breezell 自己的回合一样用于学习（超级记忆）。Claude Code 在工作时也能自己用 Breezell 的记忆查询工具查询记忆，每次查询在对话中的显示和 Breezell 自己的一样。
- Claude Code 改的文件都经过 Breezell 的编辑器：和 Breezell 自己的模型一样，可以在编辑器里保留或撤销，也会列在代码审查和待审核文件栏。“自动批准编辑”“自动接受代码更改”“编辑时自动打开文件”都适用，修改后文件的 lint 与类型错误会反馈给 Claude Code（自动修复 Lint 错误）。
- Claude Code 的命令在 Breezell 的终端里执行，用的是这个窗口的默认 shell：卡片实时显示输出，可以打开终端、停止或移到后台，哪些命令不必询问由 Breezell 的批准规则决定。后台命令结束时，Claude Code 会收到通知。
- Claude Code 能像你的编辑器一样使用 Breezell 的语言服务器：查某个东西在哪里定义、在哪些地方被用到、一个函数被谁调用又调用了谁、符号的类型和文档、按名称找符号，以及文件的问题。这些查询不会改动任何东西，所以不必询问，在所有对话模式下都能用；每次查询在对话中都显示为 Breezell 自己的步骤。它自己改文件时，Breezell 在文件中发现的问题也会一起回传给它。

Breezell 会询问一次是否允许这个插件回答对话。

## 你的 Claude Code 对话也会出现在 Breezell

你在 Breezell 打开的文件夹中的 Claude Code 对话，会以第一条消息为名称，出现在该项目的对话列表中。继续其中一个对话时，Claude Code 会接着同一个会话。Claude Code 连接时以及之后每隔几分钟会同步一次，也可以点「同步对话」：

- 之后你在终端中接着说的内容，也会加进 Breezell 中的同一个对话；不会重复出现，在 Breezell 中开始的对话也一样。
- 你在 Breezell 中删除的对话，不会再被同步回来。默认只删除 Breezell 这边；在插件页面开启「删除对话时，一并删除 Claude Code 中的对话」后，Claude Code 中的对话也会一起删除（开启前会先询问，删除后无法恢复）。
- 每个文件夹会读取最新的 200 个对话。
- 对话会同步到它所属的项目：每个窗口同步的是它所开的项目，在 Agents 页中也会显示在该项目下。没有打开项目的窗口不会同步，点「同步对话」时会提示。页面和同步后的通知都会写出同步的是哪个项目。

## Antigravity CLI

Google 的 Antigravity CLI（`agy`）也可以连接，它有自己的磁贴：Box › 模型 › 账号登录 › Antigravity CLI。

1. 到 antigravity.google 安装 Antigravity CLI（Windows 上装在 Windows 或 WSL 中都可以）。
2. 在终端执行 `agy`，用你的 Google 账号登录。
3. 在 Breezell 中选择 Antigravity CLI 磁贴，开启“连接 Antigravity CLI”，并阅读开启时显示的内容。

它的模型会出现在对话的模型菜单“账号登录 › Antigravity CLI”下面，和 `agy models` 列出的一样；同一个模型有多个思考强度时（例如 Gemini 4 Hydrogen）只会出现一次，强度在模型菜单中选择。agy 在对话的项目中工作，并会接着上次的进度。在 Breezell 的对话中，它自己修改文件和运行命令的工具会关闭：它用 Breezell 的编辑工具修改文件、在 Breezell 的终端运行命令，所以每个修改和命令都由 Breezell 的自动批准设置（或你）决定，显示在对话中，并像 Breezell 自己的修改一样审查、保留或撤销。读取和搜索文件用它自己的工具。它向你提问时使用 Breezell 的问题卡片；在“规划”模式下，它的计划会显示为 Breezell 的计划卡片。你在 Breezell 配置的 MCP 服务器、Breezell 的记忆和语言工具，它都能像 Claude Code 一样使用。你附加的图片和 PDF 会存放在插件的文件夹中，让 agy 打开（它的流只接受文本）。

免 TUN 智能网络路由与系统代理桥接（`agentBridge.antigravity.proxyMode`，默认 `auto`，可通过 Antigravity CLI 磁贴上的“网络与代理…”按钮、聊天框 `/proxy` 或 **Box › 功能选项** 配置）：针对 Google Antigravity 服务的地区限制，原生 `agy` 默认忽略操作系统图形界面的系统代理，过去往往需要开启 Clash TUN 模式。插件内置轻量化无驱动代理桥接：在默认的“智能自动”模式下，会自动识别 Windows 注册表系统代理（Clash / Clash Verge / v2rayN / sing-box 开启“系统代理”即可，无需开启 TUN 模式）、macOS `scutil --proxy`、Linux GNOME `gsettings` 与编辑器 `http.proxy`，遇到 `socks5://` 代理时自动通过进程内 `127.0.0.1` 回环 HTTP `CONNECT` 桥接器转发（支持认证与远程域名解析以规避本地 DNS 污染），同时强制保留 `NO_PROXY=127.0.0.1,localhost,::1` 确保本地 MCP 工具服务直连不受影响；未开代理或代理软件已关闭时自动回退检测本机直连；当直连与代理均不可达或当前节点地区不受支持时，自动弹出诊断提示并提供一键配置与连通延迟测试，也可手动切换为“系统代理”“本机直连”或“自定义代理”（`agentBridge.antigravity.proxyUrl`）。

它的磁贴页面会显示你方案的用量限额，内容和 agy 自己的 `/usage` 一样（Gemini 模型、Claude 与 GPT 模型，各有 5 小时和每周限额）：已用多少、什么时候重置。`/usage` 由 agy 自己回答，不会调用模型，也不会加入它的记录。模型思考时，对话会显示“Thinking”和经过的时间；它的思考摘要会在写出的同时出现在这个区块里（“Thought”），跟着 agy 写下的进度（每隔几秒一段），步骤完成时补齐。agy 的流只说明思考用了多少，所以摘要是从 agy 自己的对话记录（在 `~/.gemini/antigravity-cli` 中）读取的。显示思考需要比 1.4.68 新的 Breezell（较旧的版本只会显示回复）；只有 Breezell 自己的运行环境能读取 SQLite（`node:sqlite`）时，思考才会在写出的同时显示，否则在每个步骤完成后显示。agy 不会说明模型的上下文有多大，所以上下文圈使用 Breezell 的默认大小。

agy 把工作交给子代理时，子代理会像 Breezell 自己的子代理一样显示：它有自己的一行，在后台工作；也有自己的页面，每个步骤完成后会显示它的思考、文字和工具调用。那一行会写出它正在做什么，并在它回传报告后结束。它修改文件和运行命令也通过 Breezell 的工具，显示在它自己的页面上，和 agy 本身一样。agy 不会把子代理的步骤放进流，所以子代理的页面是跟着 agy 为子代理对话留下的记录更新的。除非你要求 agy 用别的模型，子代理都使用这个对话的模型（这是 agy 自己的规则；你自定义、并且在定义中写明模型的子代理会用那个模型），所以磁贴上不需要这个开关；子代理行会显示它实际使用的模型。

Breezell 的工具以 MCP 服务器的方式交给 agy，配置写在插件自己的文件夹中（每个对话一个）：不会写入 agy 的设置，你自己在终端运行的 agy 也不受影响。这个服务器只在 127.0.0.1 上响应，每个 agy 程序使用各自的密钥（消息之间保持运行的程序沿用它的密钥，新启动的程序换新密钥）；WSL 中的 agy 由 Breezell 自己的程序转发消息。由于 agy 在规则、技能和 Eager MCP 工具之间共享 20,000 token 预算，超限时会将体积最大的 Eager 工具驱逐并禁用，因此插件只将核心终端、文件编辑、提问与计划工具以紧凑形式设为 Eager，其余 `run_script`、浏览器、数据库、语言工具、记忆工具以及你在 Breezell 配置的 MCP 服务器都保留完整描述和参数作为 Lazy 工具按需调用，不再被驱逐丢失。你在 Breezell 配置的 MCP 服务器一律会提供给 agy，由 Breezell 运行。agy 自己配置的 MCP 服务器（`agy mcp list`），每次调用都会通过插件交给每个 agy 程序的检查，像 Breezell 自己的 MCP 工具一样在 Breezell 中询问：“MCP 工具”自动批准开启时直接运行，关闭时要你批准后才会运行。agy 只在它信任的项目中运行这个检查；在其他项目中它会拒绝这类调用并停下，这时 Breezell 会用问题卡片问你是否放行并继续。

agy 读取对话项目中的文件、你附加的文件、软链接技能目录及其自身运行目录时无需询问。当它读取项目外真实存在的文件时，插件的实时 `PreToolUse` 守卫会直接唤起 Breezell 原生行内批准卡片（开启自动批准时毫秒级直接放行），不会取消并行工具或中断整轮对话；不存在的路径会直接干净返回，不再误弹窗。想让 agy 不必询问就能读取的文件和文件夹，写进设置 `agentBridge.antigravity.readablePaths`，每项写完整路径（文件夹以 `/` 结尾）；插件存放 agy 连接设置的文件夹永远不能读取。agy 还没说完就中断的回复会显示错误，并像连接中断一样在同一个会话继续。

磁贴上的“删除对话时，一并删除 Antigravity CLI 中的对话”（默认关闭）：在 Breezell 删除对话时，agy 中的这段对话和它的子代理对话也会一并删除，也就是 agy 文件夹（`~/.gemini/antigravity-cli`）中的记录和笔记。agy 1.5.19 或更新的版本还会让 agy 自己忘掉历史列表和搜索中的标题与内容；较旧的版本仍可能列出它的标题，但已经打不开。无论这个开关如何，插件为已删除对话保存的内容（连接设置、你附加的图片）都会删除。目前还不支持：同步你在 Breezell 以外与 agy 的对话，以及单独停止 agy 的某个子代理（停止会连同子代理一起停止这次回复）。在“纠缠”模式下，agy 与 Claude Code 一样运行完整的原生 `CausalRuntime v2` 状态机、聊天流因果卡片、顶部浮动栏与 **Box › 纠缠仪表盘** 空间，并支持 `/compact` 手动与自动上下文压缩。

## 消息之间保持代理程序运行

默认关闭。平时每条消息都会重新启动 Claude Code 或 agy，它要先读回对话才开始回答。在任一磁贴页面上的“消息之间保持运行…”（两者共用一个设置 `agentBridge.keepAlive.minutes`），可以让对话的代理程序在回复后继续运行 5、15 或 30 分钟、1 小时，或你自己设定的时间（最长 4 小时）：

- 好处：你在这个对话的下一条消息会直接交给正在运行的代理程序，回复开始得更快（Claude Code 每条约快 1 秒）。agy 的回复主要取决于 Google 的服务器，所以提升不大。
- 代价：每个保持中的对话会一直占用约 200–300 MB 内存，直到闲置你选的时间；保持的对话越多，占用越多。它不会减少 token 用量。
- 每个对话最多保持一个。闲置达到你选的时间、你停止回复或回复失败、你更换它的模型或思考强度、切换到允许它做其他事的模式（下一条消息会在同一个对话重新启动它）、关闭这个设置或断开磁贴，以及 Breezell 关闭时，都会关闭它。磁贴页面会显示这个设置和目前保持了几个。

## 插件的页面

Box › 插件 › Agent Bridge 会显示和 Claude Code 卡片相同的页面：连接状态、账号、用量、上次同步的结果，以及「同步对话」按钮。

## 会读取哪些信息

只读取 Claude Code 执行 `claude --version`、`claude auth status` 和它自己的 `/usage` 命令时打印的内容（以 `claude -p /usage --no-session-persistence` 执行：由 Claude Code 自己回答，不会询问模型、不会消耗你的用量，也不会加入你的会话记录），和你在终端看到的一样。模型菜单是向 Claude Code 询问它提供哪些模型（和 Anthropic 的 Agent SDK 用的是同一个请求；不会发送消息，所以不会使用任何模型）。为了同步对话，它会读取 Breezell 中打开的文件夹的 Claude Code 对话文件（位于 `~/.claude/projects`），只读这些。它不会读取、存储或转交你的登录凭证。账号与用量信息不会发送到任何地方，只留在这台电脑的这一页上。你用 Claude Code 模型发送的内容会交给你的 Claude Code，由它像在终端中一样处理。开关关闭时，插件完全不会执行 Claude Code。Antigravity CLI 方面，它读取 `agy --version`、`agy models` 和它自己的 `/usage` 打印的内容，并为了显示思考和子代理的页面，读取 agy 自己为 Breezell 中每个对话及其子代理留下的记录；不会读取它的设置或你的登录信息。
