<div align="center">

<img src="./icon.svg" width="72" alt="dsh-time-anchor 图标" />

# dsh-time-anchor

**让 DeepSeek Harness（DSH）真正读懂时间，而不是只会报时。**

区分对话空档与本轮执行耗时 · 对缓存友好 · 零运行时依赖

[English](./README.md) | **简体中文**

[![Test](https://github.com/Saloninus1573/dsh-time-anchor/actions/workflows/test.yml/badge.svg)](https://github.com/Saloninus1573/dsh-time-anchor/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/Saloninus1573/dsh-time-anchor)](https://github.com/Saloninus1573/dsh-time-anchor/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node.js 24](https://img.shields.io/badge/node-24-brightgreen.svg)](https://nodejs.org/)
[![Dependencies: 0](https://img.shields.io/badge/dependencies-0-orange.svg)](./package.json)

</div>

## 为什么需要它？

普通时间戳只告诉模型“现在几点了”，不告诉它这些时间花在了哪里。上一轮结束于 06:35，本轮开始于 06:38，到 08:05 测试还在跑：只报时的时钟会显示已经很晚，模型容易误以为你离开了一个小时。实际上两轮之间只隔了 3 分钟，是本轮任务已经持续了 1 小时 27 分钟。

**dsh-time-anchor** 把这两个信号同时交给模型：

```text
时间锚点：2026-12-01 08:05 周二（Asia/Shanghai，UTC+08:00）；两轮间隔3 分钟；本轮已持续1 小时 27 分钟。
```

## 你能得到什么

- **两个时钟，而不是一个。** 分别报告两个有效轮次之间的空档和本轮已经运行的时长。长测试不会再把“距离上一条消息多久”撑大。
- **缓存友好的更新方式。** 读数通过 `systemPrompt.context` 注册，由 DSH 渲染进动态运行时上下文快照。同一轮内默认复用读数最多 2 分钟（`refreshIntervalMs`），并且文本不变时 DSH 不会提交新快照。时间更新落在对话尾部，不会重写前面的内容。
- **克制，不替用户加戏。** 不学习用户习惯、不额外调用模型、不写会话日志。只有本轮包含直接用户消息（`source.kind === 'user'`）时才追加判断提示；自动继续、重试和注入消息只给事实。不会推断“用户睡了一觉”。
- **出错时安静降级。** 遇到补写的 `interrupted`、`forked` 或缺失的结束时间，改用上一轮最后一条有效活动并标明估算。时间缺失或倒退时省略无法计算的部分。读取失败时跳过本次注入，不让提示词组装失败。
- **零依赖，无需构建。** 纯 JavaScript 实现，自带断言测试和七种时间场景的预览脚本。

## 安装

1. 从 [Releases](https://github.com/Saloninus1573/dsh-time-anchor/releases) 下载最新版 zip，或克隆源码；找到同时包含 `package.json`、`index.js` 和 `cordis.patch.yml` 的目录。
2. **图形界面：** 在 DSH 中打开 **Plugins → Add plugin**，选择该目录。也可以让助手调用 `plugin_manager`，操作选 `install_bundle`，`target` 填该目录的绝对路径。
3. **CLI：** 在源码目录下运行，按需替换 profile 名称。

   ```powershell
   dsh plugin --profile desktop add "link:$((Get-Location).Path)"
   ```

   ```sh
   dsh plugin --profile desktop add "link:$PWD"
   ```

4. 新开会话，检查 **Current runtime context** 中是否出现 `时间锚点`。

> **兼容性：** 清单声明 `engines.dsh: ^0.3.0-rc.4`，该范围已经覆盖 DSH `0.3.0-rc.5` 及后续 `0.3.x` 版本。初版在 DSH Desktop 0.3.0-rc.4 上通过本地 bundle 安装验证；已核对 rc.5 宿主接口，本插件使用的 API 没有变化。当前 1.1.0 修订版的完整宿主回归，以及界面与 CLI 安装路径的独立验证，仍待补上。升级 DSH 后建议重新检查上下文。
>
> 若同时启用 DSH 内置的 `@deepseek-ai/dsh-time-context`，上下文里可能看到两条时间读数。本插件保留自己的间隔提示，不修改内置插件。`locale/` 下的 JSON 只负责 DSH 界面里的插件标题和描述，运行时提示目前仍是中文。

## 时间如何计算

- **两轮间隔**取本轮 `turn/start` 减去上一有效轮的 `turn/end`。跳过没有直接用户消息、助手消息或工具结果的空轮。排队可能使间隔接近零，因此不能据此推断用户离开了多久。
- **本轮持续时间**取当前时间减去本轮开始时间。默认满 5 分钟后显示，包括模型生成、工具执行、等待授权以及休眠。
- **异常与分支：** 遇到补写的 `interrupted`、`forked` 结束或缺失结束时间时，上轮边界改用最后一条有效活动并标明估算。取消、受阻、失败和输出达到上限会保留状态。时间缺失或倒退时省略无法计算的部分。

只有本轮含直接用户消息（`source.kind === 'user'`）时才追加判断提示。自动继续和重试仅展示事实。上一有效轮可能包含自动任务，间隔不代表两次人工发言的间隔。

| 默认条件 | 提示 |
|---|---|
| 无上轮记录或间隔不足 10 分钟 | 只提供可用事实 |
| 间隔至少 10 分钟 | 结合内容判断是否延续任务，有歧义再问 |
| 间隔至少 3 小时且符合夜间条件 | 补充夜间提示，不推断用户睡眠 |
| 间隔至少 36 小时 | 用核实项目现状的提醒替代夜间提示 |

所有提示均受 `adviceGapMinutes` 控制。

<details>
<summary><b>夜间规则</b></summary>

夜间判断使用两轮之间的空档。跨本地日期时，间隔满 20 小时、起点在 18 时及以后或终点早于 10 时，满足其一即可。同一天则看起点是否在 22 时及以后，或任一端早于 7 时。不足 3 小时的空档一律不算。

</details>

## 运行方式

插件通过 `systemPrompt.context` 注册一条动态内容。DSH 把它渲染进 **Current runtime context** 快照，新快照取代此前的运行时上下文快照。同一轮内默认复用读数最多 `refreshIntervalMs`，新增直接用户消息或达到持续时间阈值时提前刷新。切换轮次或会话后重新计算。读取异常时跳过本次注入。

## 配置

全部可选，写在 `cordis.patch.yml` 的 `config` 里：

| 字段 | 默认 | 含义 |
|---|---|---|
| `timeZone` | 进程时区 | 当前轮没有唯一浏览器时区时使用的 IANA 时区 |
| `refreshIntervalMs` | `120000` | 同轮缓存时长上限（毫秒），设为 0 关闭缓存 |
| `adviceGapMinutes` | `10` | 间隔达到多少分钟才附加判断规则；低于它只报事实 |
| `elapsedMinutes` | `5` | 本轮持续时间达到多少分钟后显示 |
| `required` | `false` | 即使某个作用域关闭了运行时上下文也保留这一条 |
| `order` | `10000` | 在运行时上下文块里的排序位置，数值越大越靠后 |

当轮只有一个有效的浏览器时区时优先使用它。缺失、全部无效或有效时区冲突时，依次回落到配置值和 DSH 进程时区。无效的显式时区会在插件加载时报错。

如希望在浏览器没有上报时使用北京时间，把 `config: {}` 替换为以下配置，保留原有缩进：

```yaml
config:
  timeZone: Asia/Shanghai
```

## 本地验证

使用 Node.js 24，在源码目录运行以下命令。无需安装依赖。

```sh
node test/smoke.mjs
node test/preview.mjs
```

前者执行断言，后者展示七种固定时间场景。也可以使用 `npm test` 和 `npm run preview`。

<details>
<summary><b>预览输出：七种场景</b></summary>

```text
=== 第一轮 ===
时间锚点：2026-12-01 08:05 周二（Asia/Shanghai，UTC+08:00）。

=== 长任务 ===
时间锚点：2026-12-01 08:05 周二（Asia/Shanghai，UTC+08:00）；两轮间隔3 分钟；本轮已持续1 小时 27 分钟。

=== 3 分钟前 ===
时间锚点：2026-12-01 08:05 周二（Asia/Shanghai，UTC+08:00）；两轮间隔3 分钟。

=== 2 小时前（上午） ===
时间锚点：2026-12-01 08:05 周二（Asia/Shanghai，UTC+08:00）；两轮间隔2 小时。结合内容判断是否延续任务，有歧义再问。无需主动报时。

=== 昨晚 23:40 ===
时间锚点：2026-12-01 08:05 周二（Asia/Shanghai，UTC+08:00）；两轮间隔8 小时 25 分钟。间隔跨夜或涉及凌晨。结合内容判断是否延续任务，有歧义再问。无需主动报时。

=== 今天凌晨 01:30 ===
时间锚点：2026-12-01 08:05 周二（Asia/Shanghai，UTC+08:00）；两轮间隔6 小时 35 分钟。间隔跨夜或涉及凌晨。结合内容判断是否延续任务，有歧义再问。无需主动报时。

=== 三天前 ===
时间锚点：2026-12-01 08:05 周二（Asia/Shanghai，UTC+08:00）；两轮间隔3 天。间隔较长，涉及项目现状时先核实。结合内容判断是否延续任务，有歧义再问。无需主动报时。
```

</details>

## 许可证

[MIT](./LICENSE)
