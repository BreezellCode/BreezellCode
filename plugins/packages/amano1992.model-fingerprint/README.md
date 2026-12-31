# 模型指纹

A [Breezell](https://breezell.com) plugin (`amano1992.model-fingerprint`).

## 功能

基于 [lm.ikale.io](https://lm.ikale.io/docs/sdk/) 的 lm-detector（npm 包 `lmfpd-sdk`）检测 Breezell 接入的模型指纹：

- 弹窗里选择**模型**和**思考强度**，点「开始测试」发一轮数字序列挑战（3 道，每道要求 292–332 个 1–355 的整数）。
- 实时显示每条样本的状态（排队 / 等待响应 / 生成中 / 完成 / 截断 / 失败）、整数个数和首字耗时。
- 测试完成后给出排名第一的模型、家族、置信度和前 12 名候选的排名分数与概率，以及每条回答的解析细节、语言模型回答检查和说明文字。

## 两条请求通道

| 模型来源 | 通道 | 思考强度 |
|---|---|---|
| 自定义 API（`providers.list` 能匹配到 provider 的模型） | 用 SDK 的 `detect` 直连提供方 | 真正作为 `effort` 发给模型（`none` 在 Messages 下表示关闭思考） |
| Breezell 内置模型 | 用 `vscode.breezell.models.request` 发同样的挑战，再按 SDK 的取样规则检查并用 `analyze` 评分 | 不支持（Breezell 插件 API 没有 effort 参数），界面会提示 |

直连需要 `providers.read` 权限（首次使用时询问），且套餐包含 Custom API；被拒绝或套餐不包含时会提示，不会静默改用其他通道。

## 注意

- 结果保存在插件的全局状态里，关闭弹窗或重启 Breezell 后仍然可见。
- 检测参数和参考库（约 7.5 MB）第一次加载时下载并缓存到插件存储目录，之后按 24 小时间隔在后台检查更新。
- 每次测试都会像在聊天里发消息一样消耗模型额度；3 道挑战会发 3 个请求（Breezell 通道按同时 2 个请求发送）。
- 排名是参考库内的封闭集合排序，不是身份证明；不在库里的模型也会得到一个最像的候选。

## 打开方式

声明了启动器，因此在 Box 侧栏的「插件」分组里名为「模型指纹」，点击后打开插件的独立窗口。

## 权限

- `models.select`、`providers.list`（普通权限）：读取模型选择器和自定义 API 列表。
- `models.request`（危险权限）：向内置模型发挑战。
- `providers.read`（危险权限）：读取自定义 API 的地址和 Key，用于按指定思考强度直连测试。
- `ui.contribute`（普通权限）：声明启动器和窗口。

## Develop

```bash
npm install
npm run build
npm run typecheck
npm run validate
```

## Package

```bash
npm run package:open     # 源码随包发布
npm run package:closed   # 仅压缩后的构建产物
```

生成 `amano1992.model-fingerprint-<version>.vsix`，在 Breezell 的「插件 › 已安装 › 安装本地 .vsix」里安装。
