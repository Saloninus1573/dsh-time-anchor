/**
 * dsh-time-anchor — a clock in front of every request.
 *
 * The plugin registers one dynamic runtime-context contribution with the
 * `systemPrompt` service. The Agent loop re-reads that contribution while
 * preparing each step and folds it into the single "Current runtime context"
 * snapshot, which it replaces instead of appending to history. Readings may be reused
 * within a turn. Short gaps show facts only. Longer gaps add guidance to
 * judge continuity from the conversation, with overnight and multi-day variants.
 *
 * Config (all optional):
 *   timeZone            IANA zone used when the open turn reports no browser
 *                       zone. Defaults to the process zone.
 *   refreshIntervalMs   Minimum gap between two renders inside one turn, so a
 *                       long tool-heavy turn does not rewrite the snapshot on
 *                       every step. Defaults to 120000 (2 minutes).
 *   adviceGapMinutes    Gap at or above which the reading adds the judgment
 *                       rule. Below it, only the facts are shown. Defaults
 *                       to 10.
 *   elapsedMinutes      Show elapsed wall time after this many minutes (5).
 *   required            Keep the contribution even when runtime context is
 *                       suppressed for a scope. Defaults to false.
 *   order               Sort order inside the runtime-context block. Defaults
 *                       to 10000 (late, close to the request).
 */

export const name = 'time-anchor'

export const inject = ['systemPrompt']

const DEFAULT_REFRESH_MS = 120_000
const DEFAULT_ADVICE_GAP_MINUTES = 10
const DEFAULT_ORDER = 10_000
/** A gap shorter than this cannot be "overnight", whatever the clock says. */
const NIGHT_MIN_GAP_MS = 3 * 3_600_000

/** zone -> Intl.DateTimeFormat */
const formatters = new Map()

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function canonicalZone(value) {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new TypeError(`time-anchor: timeZone must be a string, got ${typeof value}`)
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
  } catch (error) {
    throw new Error(`time-anchor: invalid IANA timeZone ${JSON.stringify(value)}`, { cause: error })
  }
}

function formatterFor(timeZone) {
  const key = timeZone ?? ''
  const cached = formatters.get(key)
  if (cached !== undefined) return cached
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    ...(timeZone === undefined ? {} : { timeZone }),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
    timeZoneName: 'longOffset',
  })
  formatters.set(key, formatter)
  return formatter
}

/** "2026-11-30 22:32 周一" plus the zone offset text. */
function formatStamp(formatter, instant) {
  const parts = Object.fromEntries(formatter.formatToParts(instant).map((part) => [part.type, part.value]))
  const offset = String(parts.timeZoneName ?? '').replace(/^GMT$/, 'UTC+00:00').replace(/^GMT/, 'UTC')
  return {
    text: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.weekday ?? ''}`.trim(),
    offset,
  }
}

/** Compact whole-minute gap, Chinese units. */
function formatGap(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 1) return '不到 1 分钟'
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`
  if (hours > 0) return mins > 0 ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`
  return `${mins} 分钟`
}

/** Index of the newest `turn/start` event, or -1 when the session has none. */
function currentTurnStart(session, end, cached) {
  // DSH sessions are append-only. Inspect just the suffix between steps.
  const from = cached && end >= cached.end ? cached.end : 0
  for (let seq = end - 1; seq >= from; seq -= 1) {
    const event = session.eventAt(seq)
    if (event?.type === 'turn/start') return seq
    if (event?.type === 'user/message' && cached) cached.text = undefined
  }
  return from ? cached.turnStart : -1
}

// Ignore empty turns. Repair and fork closers can be written long after activity.
function previousBoundary(session, start) {
  let close, activity
  for (let i = start - 1; i >= 0; i--) {
    const event = session.eventAt(i)
    if (!event) continue
    if (event.type === 'turn/end') close = event
    if (event.type === 'assistant/message' || event.type === 'tool/result' ||
        (event.type === 'user/message' && event.data?.source?.kind === 'user')) {
      activity ??= event
    }
    if (event.type === 'turn/start' || i === 0) {
      if (activity) {
        const reason = close?.data?.reason?.kind
        const valid = close && close.data?.turn === event.data?.turn &&
          Number.isFinite(close.time) && close.time >= activity.time &&
          reason !== 'interrupted' && reason !== 'forked'
        return { time: valid ? close.time : activity.time, estimated: !valid, reason }
      }
      close = undefined
    }
  }
}

/** The browser zone reported by the open turn, when it is unique. */
function requestZone(session, turnStart, end) {
  if (turnStart < 0) return undefined
  const zones = new Set()
  for (let seq = turnStart; seq < end; seq += 1) {
    const event = session.eventAt(seq)
    if (event?.type !== 'user/message') continue
    const source = event.data?.source
    if (source?.kind !== 'user' || typeof source.clientTimeZone !== 'string') continue
    try {
      zones.add(new Intl.DateTimeFormat('en-US', { timeZone: source.clientTimeZone }).resolvedOptions().timeZone)
    } catch {
      // A refused zone is the request layer's problem; fall back to config.
    }
  }
  return zones.size === 1 ? [...zones][0] : undefined
}

/** Local calendar day and hour for one instant in the formatter's zone. */
function localDayHour(formatter, instant) {
  const parts = Object.fromEntries(formatter.formatToParts(instant).map((part) => [part.type, part.value]))
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
  }
}

/**
 * Whether the gap plausibly spans a night's sleep: the two readings sit on
 * different local days and one of them is in the evening/morning edge, or the
 * gap starts late and ends early on the same day. Short gaps never count.
 */
function crossesNight(formatter, previous, now, gapMs) {
  if (gapMs < NIGHT_MIN_GAP_MS) return false
  const before = localDayHour(formatter, previous)
  const after = localDayHour(formatter, now)
  if (before.day !== after.day) {
    // Any gap this long has crossed a night regardless of its endpoints.
    if (gapMs >= 20 * 3_600_000) return true
    return before.hour >= 18 || after.hour < 10
  }
  return before.hour >= 22 || before.hour < 7 || after.hour < 7
}

function render(session, options, now, turnStart, end) {
  const zone = requestZone(session, turnStart, end) ?? options.timeZone
  const formatter = formatterFor(zone)
  const current = formatStamp(formatter, now)
  const facts = ['时间锚点：' + current.text + '（' + formatter.resolvedOptions().timeZone + '，' + current.offset + '）']
  const start = turnStart < 0 ? undefined : session.eventAt(turnStart)?.time
  if (!Number.isFinite(start) || start > now) return facts.join('') + '。'

  const previous = previousBoundary(session, turnStart)
  const gap = start - previous?.time
  if (Number.isFinite(gap) && gap >= 0) {
    facts.push((previous.estimated ? '本轮开始距上轮最后活动约' : '两轮间隔') + formatGap(gap))
    const status = new Map([
      ['aborted', '已取消'], ['blocked', '受阻'], ['error', '出错'],
      ['max-tokens', '达到输出上限'], ['interrupted', '意外中断'], ['forked', '在分支处截断'],
    ]).get(previous.reason)
    if (status) facts.push('上轮' + status)
  }
  if (now - start >= options.elapsedMs) facts.push('本轮已持续' + formatGap(now - start))
  let text = facts.join('；') + '。'
  if (!(gap >= options.adviceGapMs)) return text

  // Automated continuations and retries must not imply a human returned.
  for (let i = turnStart + 1; i < end; i++) {
    const event = session.eventAt(i)
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') continue
    if (gap >= 36 * 3_600_000) text += '间隔较长，涉及项目现状时先核实。'
    else if (crossesNight(formatter, previous.time, start, gap)) text += '间隔跨夜或涉及凌晨。'
    return text + '结合内容判断是否延续任务，有歧义再问。无需主动报时。'
  }
  return text
}

/**
 * Register the runtime-context contribution for the lifetime of `ctx`.
 * @param ctx - plugin context; the contribution is disposed with it.
 * @param config - optional row configuration.
 */
export function apply(ctx, config) {
  const renderCache = new WeakMap()
  const raw = config ?? {}
  const options = {
    timeZone: canonicalZone(raw.timeZone),
    refreshIntervalMs: Math.max(0, Math.floor(finiteOr(raw.refreshIntervalMs, DEFAULT_REFRESH_MS))),
    elapsedMs: Math.max(0, finiteOr(raw.elapsedMinutes, 5)) * 60_000,
    adviceGapMs: Math.max(0, finiteOr(raw.adviceGapMinutes, DEFAULT_ADVICE_GAP_MINUTES)) * 60_000,
  }

  ctx.systemPrompt.context({
    name: 'time-anchor',
    order: finiteOr(raw.order, DEFAULT_ORDER),
    required: raw.required === true,
    interpolate: false,
    text: (assembly) => {
      try {
        const agent = assembly?.agent
        const session = agent?.session
        if (!session) return ''
        const end = Number(session.seq)
        if (!Number.isSafeInteger(end) || end < 0) return ''
        const now = Date.now()
        const entry = renderCache.get(agent)
        const cached = entry?.session === session && end >= entry.end ? entry : undefined
        const turnStart = currentTurnStart(session, end, cached)
        const startedAt = turnStart >= 0 ? session.eventAt(turnStart)?.time : undefined
        const showElapsed = now - startedAt >= options.elapsedMs
        if (cached?.text && cached.turnStart === turnStart && cached.showElapsed === showElapsed &&
            now - cached.at >= 0 && now - cached.at < options.refreshIntervalMs) {
          cached.end = end
          return cached.text
        }
        const text = render(session, options, now, turnStart, end)
        renderCache.set(agent, { session, end, showElapsed, at: now, turnStart, text })
        return text
      } catch (error) {
        // Prompt assembly must never fail because the clock could not read.
        try {
          ctx.logger?.warn?.('time-anchor: skipped a reading', error)
        } catch {
          // Logging is best effort during prompt assembly.
        }
        return ''
      }
    },
  })
}
