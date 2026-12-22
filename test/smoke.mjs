import assert from 'node:assert/strict'
import { apply } from '../index.js'

// Freeze the clock so the fixtures below are deterministic.
const FIXED = Date.parse('2026-12-01T08:05:00+08:00')
const realNow = Date.now
Date.now = () => FIXED

const HOUR = 3_600_000
const MINUTE = 60_000

let contribution
apply(
  {
    systemPrompt: { context: (entry) => ((contribution = entry), () => {}) },
    logger: { warn: () => {} },
  },
  { timeZone: 'Asia/Shanghai', refreshIntervalMs: 0 },
)

function sessionOf(events) {
  return { seq: events.length, eventAt: (index) => events[index] }
}

/** Previous turn ended at `previousEndedAt`; the open turn starts just now. */
function sessionAfter(previousEndedAt, zone = 'Asia/Shanghai') {
  const events = []
  if (previousEndedAt !== undefined) {
    events.push({ type: 'turn/start', data: { turn: 1 }, time: previousEndedAt - 10_000 })
    events.push({ type: 'user/message', data: { source: { kind: 'user', clientTimeZone: zone } }, time: previousEndedAt - 9_000 })
    events.push({ type: 'assistant/message', data: {}, time: previousEndedAt })
    events.push({ type: 'turn/end', data: { turn: 1 }, time: previousEndedAt })
  }
  events.push({ type: 'turn/start', data: { turn: 2 }, time: FIXED })
  events.push({ type: 'user/message', data: { source: { kind: 'user', clientTimeZone: zone } }, time: FIXED })
  return sessionOf(events)
}

const at = (iso) => Date.parse(iso)
const read = (session) => contribution.text({ agent: { session } })

assert.doesNotMatch(read(sessionAfter(undefined)), /两轮间隔|延续/)
const short = read(sessionAfter(FIXED - 5 * MINUTE))
assert.match(short, /两轮间隔5 分钟/)
assert.doesNotMatch(short, /延续|跨夜/)
for (const hours of [4, 9, 19, 20]) {
  const night = read(sessionAfter(FIXED - hours * HOUR))
  assert.match(night, /跨夜/)
  assert.doesNotMatch(night, /睡了一觉/)
}
assert.doesNotMatch(read(sessionAfter(FIXED - 2 * HOUR)), /跨夜/)
assert.match(read(sessionAfter(FIXED - 72 * HOUR)), /核实/)

// A refused browser zone falls back to the configured zone (Beijing).
assert.match(read(sessionAfter(at('2026-11-30T06:00:00+08:00'), 'Not/AZone')), /Asia\/Shanghai/)

// The latest turn and a late browser report can both lie beyond event 20,000.
const start = { type: 'turn/start', time: FIXED }
const reply = { type: 'assistant/message', time: FIXED - 3 * MINUTE }
const browser = { type: 'user/message', data: { source: { kind: 'user', clientTimeZone: 'UTC' } } }
const padding = Array(20_001).fill({ type: 'tool/start' })
assert.match(read(sessionOf([start, ...padding, reply, start, browser])), /约3 分钟/)
assert.match(read(sessionOf([start, reply, start, ...padding, browser])), /（UTC，UTC\+00:00）/)

function reader(config, logger) {
  let text
  apply({ systemPrompt: { context(entry) { text = entry.text } }, logger }, config)
  return agent => text({ agent })
}

const cached = reader()
const events = [start]
const agent = { session: { get seq() { return events.length }, eventAt: i => events[i] } }
const initial = cached(agent)
assert.ok(initial.includes(new Intl.DateTimeFormat('zh-CN').resolvedOptions().timeZone))
Date.now = () => FIXED + MINUTE
assert.equal(cached(agent), initial)
Date.now = () => FIXED + 2 * MINUTE
assert.notEqual(cached(agent), initial)
Date.now = () => FIXED
assert.equal(cached(agent), initial)
events.push(reply, start, browser)
assert.match(cached(agent), /约3 分钟/)
agent.session = sessionOf([start, { ...reply, time: FIXED - MINUTE }, start])
assert.match(cached(agent), /约1 分钟/)
assert.match(reader({ timeZone: 'Asia/Shanghai' })(agent), /Asia\/Shanghai/)
assert.match(reader({ timeZone: 'UTC' })(agent), /（UTC，/)
assert.throws(() => reader({ timeZone: 'Not/AZone' }), /invalid IANA/)
assert.match(read(sessionOf([start, browser, sessionAfter(undefined).eventAt(1)])), /Asia\/Shanghai/)
assert.doesNotMatch(read(sessionAfter(FIXED - 10 * MINUTE + 1)), /结合内容/)
assert.match(read(sessionAfter(FIXED - 10 * MINUTE)), /结合内容/)
assert.match(read(sessionAfter(FIXED - 36 * HOUR)), /先核实/)
assert.doesNotMatch(read(sessionAfter(FIXED - 36 * HOUR + 1)), /先核实/)
// The 87 minutes of work must never inflate a 3-minute gap.
const began = FIXED - 87 * MINUTE
const close = { type: 'turn/end', time: began - 3 * MINUTE, data: { turn: 1, reason: { kind: 'completed' } } }
const history = [
  { ...start, time: began - HOUR, data: { turn: 1 } },
  { ...reply, time: began - 12 * MINUTE }, close,
  { ...start, time: began, data: { turn: 2 } }, browser,
]
const long = read(sessionOf(history))
assert.match(long, /两轮间隔3 分钟；本轮已持续1 小时 27 分钟/)
assert.doesNotMatch(long, /判断/)
const empty = [start, { type: 'turn/end', time: FIXED }]
assert.equal(read(sessionOf([...history.slice(0, 3), ...empty, ...history.slice(3)])), long)
for (const kind of ['interrupted', 'forked']) {
  close.data.reason.kind = kind
  assert.match(read(sessionOf(history)), /最后活动约12 分钟/)
}
close.data.reason.kind = 'error'
assert.match(read(sessionOf(history)), /上轮出错/)
close.time = began - 10 * MINUTE
assert.match(read(sessionOf(history)), /结合内容/)
for (const kind of ['retry', 'inject', 'goal']) {
  assert.doesNotMatch(read(sessionOf([...history.slice(0, 4),
    { type: 'user/message', data: { source: { kind } } }])), /结合内容/)
}
assert.match(read(sessionOf([{ ...start, time: FIXED - 5 * MINUTE }])), /本轮已持续5 分钟/)
assert.doesNotMatch(read(sessionOf([{ ...start, time: FIXED - 5 * MINUTE + 1 }])), /本轮已持续/)
assert.doesNotMatch(read(sessionOf([reply, { type: 'turn/start' }])), /间隔|持续/)
const stream = [{ ...start, time: FIXED - 4 * MINUTE }]
const running = { session: { get seq() { return stream.length }, eventAt: i => stream[i] } }
const before = cached(running)
stream.push({ type: 'tool/result', time: FIXED })
assert.equal(cached(running), before)
Date.now = () => FIXED + MINUTE
assert.match(cached(running), /本轮已持续5 分钟/)
stream.push(browser)
assert.match(cached(running), /（UTC，/)
Date.now = () => FIXED
const broken = { session: { seq: 1, eventAt() { throw Error('read failed') } } }
assert.equal(reader({}, { warn() { throw Error('logger failed') } })(broken), '')

assert.equal(contribution.name, 'time-anchor')
assert.equal(contribution.order, 10_000)
assert.equal(contribution.interpolate, false)
assert.equal(typeof contribution.text, 'function')

Date.now = realNow
console.log('ok')
