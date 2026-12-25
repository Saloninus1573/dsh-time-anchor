<div align="center">

<img src="./icon.svg" width="72" alt="dsh-time-anchor icon" />

# dsh-time-anchor

**Give DeepSeek Harness (DSH) real time awareness, not just a clock.**

Separates idle gaps from active turn duration · Cache-conscious · Zero runtime dependencies

**English** | [简体中文](./README.zh-CN.md)

[![Test](https://github.com/Saloninus1573/dsh-time-anchor/actions/workflows/test.yml/badge.svg)](https://github.com/Saloninus1573/dsh-time-anchor/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/Saloninus1573/dsh-time-anchor)](https://github.com/Saloninus1573/dsh-time-anchor/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node.js 24](https://img.shields.io/badge/node-24-brightgreen.svg)](https://nodejs.org/)
[![Dependencies: 0](https://img.shields.io/badge/dependencies-0-orange.svg)](./package.json)

</div>

## Why this plugin?

A plain timestamp tells a model what time it is, but not how the time was spent. If the previous turn ended at 06:35, the current turn started at 06:38, and a test suite is still running at 08:05, a naive clock only shows the late hour — which can make the model assume you left for an hour. In reality, only 3 minutes passed between turns, and the current task has been running for 1h 27m.

**dsh-time-anchor** gives the model both signals:

```text
时间锚点：2026-12-01 08:05 周二（Asia/Shanghai，UTC+08:00）；两轮间隔3 分钟；本轮已持续1 小时 27 分钟。
```

> Runtime prompts are currently Chinese. This line reads: "Time anchor: 2026-12-01 08:05 Tuesday (Asia/Shanghai, UTC+08:00); gap between turns: 3 minutes; current turn elapsed: 1 hour 27 minutes."

## What you get

- **Two clocks, not one.** The plugin reports the gap between valid turns and, separately, how long the current turn has been running. A long test run no longer inflates the apparent time since the last message.
- **Cache-conscious updates.** Readings are registered through `systemPrompt.context` and rendered in DSH's dynamic runtime-context snapshot. Within a turn, a reading is reused for up to 2 minutes (`refreshIntervalMs`), and DSH only commits a new snapshot when the text changes. Clock updates therefore stay at the conversation tail instead of rewriting earlier content.
- **Restraint by design.** No habit profiling, no extra model calls, no session log. Continuity hints are added only in turns containing a direct user message (`source.kind === 'user'`); automated continuations, retries and injected prompts get facts only. It never claims you slept.
- **Fails quietly.** Interrupted or forked turns fall back to the last valid activity and are marked as estimates. Missing or backwards timestamps omit the parts that cannot be computed. A read failure skips the reading instead of breaking request assembly.
- **Zero dependencies, no build step.** Pure JavaScript. Ships with assertion tests and a seven-scenario preview script.

## Installation

1. Download the latest release zip from [Releases](https://github.com/Saloninus1573/dsh-time-anchor/releases), or clone the repository, then locate the folder that contains `package.json`, `index.js`, and `cordis.patch.yml`.
2. **GUI:** in DSH, open **Plugins → Add plugin** and select that folder. You can also ask the assistant to call `plugin_manager` with action `install_bundle` and the folder's absolute path as `target`.
3. **CLI:** run this from the source folder, replacing the profile if needed.

   ```powershell
   dsh plugin --profile desktop add "link:$((Get-Location).Path)"
   ```

   ```sh
   dsh plugin --profile desktop add "link:$PWD"
   ```

4. Start a new session and check that `时间锚点` appears under **Current runtime context**.

> **Compatibility:** the manifest targets `engines.dsh: ^0.3.0-rc.4`, which already includes DSH `0.3.0-rc.5` and later `0.3.x` releases. The initial release was verified on DSH Desktop 0.3.0-rc.4; the rc.5 host interface was reviewed and the APIs this plugin uses were found unchanged. Full host regression for the current 1.1.0 revision, plus independent verification of the GUI and CLI install paths, is still pending. Re-check the context after upgrading DSH.
>
> If the built-in `@deepseek-ai/dsh-time-context` is also enabled, the context may show two time readings. This plugin keeps its own gap hints and does not modify the built-in plugin. The JSON files under `locale/` localize the plugin's title and description in the DSH interface only; runtime prompt text is Chinese.

## How time is calculated

- **Gap between turns** is the current `turn/start` minus the previous valid `turn/end`. Empty turns with no direct user message, assistant message, or tool result are skipped. Queued messages can make the gap approach zero, so it does not tell you how long the user was away.
- **Current turn duration** is now minus the current turn's start. By default it appears after 5 minutes and includes model generation, tool execution, approval waits, and sleep.
- **Anomalies and branches:** for a late `interrupted` or `forked` closer, or a missing end time, the previous boundary falls back to the last valid activity and marks the result as an estimate. Cancelled, blocked, failed, and max-token endings keep their state. Missing or backwards timestamps omit the parts that cannot be computed.

Continuity hints are appended only when the current turn contains a direct user message (`source.kind === 'user'`). Automated continuations and retries show facts only. The previous valid turn may itself contain automated work, so the gap is not necessarily the time between two human messages.

| Default condition | What is added |
|---|---|
| No previous turn, or gap under 10 minutes | Facts only |
| Gap of at least 10 minutes | Judge from the content whether the task continues; ask if ambiguous |
| Gap of at least 3 hours and a night condition | Add a night note; do not infer that the user slept |
| Gap of at least 36 hours | Ask to verify the project's current state instead of the night note |

All guidance is controlled by `adviceGapMinutes`.

<details>
<summary><b>Night rule</b></summary>

The night rule uses the gap between the two turns. If it crosses a local date, it is a night gap when the gap is at least 20 hours, or when the start is at 18:00 or later, or the end is before 10:00. On the same local date, it is a night gap when the start is at 22:00 or later, or when either endpoint is before 07:00. Gaps shorter than 3 hours never count.

</details>

## Runtime behavior

The plugin registers one dynamic contribution through `systemPrompt.context`. DSH renders it into the **Current runtime context** snapshot, which supersedes earlier runtime-context snapshots. Within a turn, a reading is reused for at most `refreshIntervalMs`; a new direct user message or crossing the duration threshold refreshes it early. A new turn or session is recomputed from scratch. A read error skips this injection.

## Configuration

All fields are optional and live under `config` in `cordis.patch.yml`:

| Field | Default | Meaning |
|---|---|---|
| `timeZone` | Process time zone | IANA time zone used when the current turn has no single browser time zone |
| `refreshIntervalMs` | `120000` | Maximum age of a cached reading in the same turn (milliseconds); `0` disables caching |
| `adviceGapMinutes` | `10` | Minimum gap in minutes before guidance is appended; below it, facts only |
| `elapsedMinutes` | `5` | Show current turn duration after this many minutes |
| `required` | `false` | Keep this entry even when runtime context is disabled for a scope |
| `order` | `10000` | Sort position in the runtime-context block; larger values come later |

When the current turn reports exactly one valid browser time zone, that zone is used first. If it is missing, entirely invalid, or conflicting, the plugin falls back to the configured value and then to the DSH process time zone. An invalid explicit time zone fails at plugin load.

To use Beijing time when no browser zone is reported, replace `config: {}` with the following, keeping the existing indentation:

```yaml
config:
  timeZone: Asia/Shanghai
```

## Local verification

Use Node.js 24 and run these from the source folder. No dependency installation is needed.

```sh
node test/smoke.mjs
node test/preview.mjs
```

The first runs assertions; the second prints seven fixed scenarios. You can also use `npm test` and `npm run preview`.

<details>
<summary><b>Preview output: seven scenarios</b></summary>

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

## License

[MIT](./LICENSE)
