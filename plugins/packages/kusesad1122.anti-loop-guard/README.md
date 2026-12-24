# 上下文看门狗

大文件只读需要的几行，长日志先滤掉废话再塞进对话，查东西能合并就合并，实打实省 Token、少烧缓存；压缩上下文后自动把查过的结论和进度接回来，不再失忆重来；发现 AI 一直反复搜读、原地转圈，会及时提醒或拦下来。

A [Breezell](https://breezell.com) plugin (`kusesad1122.anti-loop-guard`).

## 功能

- **省 Token 工具**（`chat` / `agent` / `entanglement` 模式）：`batch_search` 一次多组关键词检索、`read_slice` 按行切片读（默认单次 ≤8.8 KB UTF-8，超限截断并提示实际行范围）、`file_outline` 先看大纲再切片、`run_filtered_exec` 只回传命中行/报错摘要/退出码。
- **跨压缩断点**：`checkpoint_save` / `checkpoint_read` 按会话 ID 存本地工作区状态（目标 / 已确认 / 已改 / 下一步 / 禁止重复）；检测到上下文压缩（消息索引回缩）或新会话首条消息时，自动把断点注回上下文。
- **死循环刹车**：统计每会话读/搜/改计数、重复搜索/重复读取/重复执行与连续无写入步数，超阈值在状态条与面板告警；开启「拦截」且授权后，注入纠偏提示并拒绝明显重复的调用。阈值见设置 `antiLoopGuard.*`，面板可一键暂停/恢复/重置。
- **轻量 UI**：输入框上方紧凑状态条（无状态时自动收起）、Webview 面板、`/guard` 系列斜杠命令、工具栏「看门狗」按钮。

## 权限

| 权限 | 等级 | 用途 |
|---|---|---|
| `chat.events` | normal | 监听轮次起止以维护计数（不读内容） |
| `ui.contribute` | normal | 状态条页面、面板入口、斜杠命令、设置卡 |
| `chat.read` | dangerous | 列出真实会话下拉框、自动提取并保存断点、压缩检测（消息索引） |
| `agent.tools` | dangerous | 注册上面 7 个 Agent 工具（首次使用时询问） |
| `agent.hooks` | dangerous | 工具调用前计数/拦截、写入时自动记入断点、调用后记账 |
| `chat.send` | optional（dangerous） | 面板「注入提醒」把断点发进会话 |
| `chat.intercept` | optional（dangerous） | 拦截 `/guard` 命令、注回断点与纠偏提示 |

未授权时对应功能自动降级（工具不可见、只告警不拦截、断点仍可经面板/命令保存），插件不会失效。

## Develop

```bash
npm install
```

Open this folder in Breezell and press **F5**: the plugin runs in a development window.
Plugins run only while you are signed in to Breezell.

- `src/extension.ts` — the plugin. Besides the VS Code API it can use `vscode.breezell`
  (typings in `types/breezell.d.ts`); ask only for the permissions you need in
  `package.json` › `breezell.permissions`.
- `npm run validate` — check `package.json`.

## Package

```bash
npm run package:open     # open source: the source ships in the package
npm run package:closed   # closed source: minified build only, no source
```

Either command writes `kusesad1122.anti-loop-guard-<version>.vsix`. Install it in Breezell from
**Plugins › Installed › Install local .vsix**. It works without uploading it anywhere.

## Publish to the Breezell plugin market

1. Fork [BreezellCode/BreezellCode](https://github.com/BreezellCode/BreezellCode) and clone your fork.
2. `node tools/breezell-plugin.mjs submit --market <path to your clone>`
3. Commit, push and open a pull request. The market check runs on it.

Guide: <https://github.com/BreezellCode/BreezellCode/tree/main/plugins>
