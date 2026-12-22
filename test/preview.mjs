import { apply } from '../index.js'

// Render a few representative readings without a live agent.
const FIXED = Date.parse('2026-12-01T08:05:00+08:00')
Date.now = () => FIXED

let contribution
apply(
  {
    systemPrompt: { context: (entry) => ((contribution = entry), () => {}) },
    logger: { warn: () => {} },
  },
  { timeZone: 'Asia/Shanghai', refreshIntervalMs: 0 },
)

function sessionAfter(previousEndedAt, elapsed = 0) {
  const events = []
  if (previousEndedAt !== undefined) {
    events.push({ type: 'turn/start', data: { turn: 1 }, time: previousEndedAt - 10_000 })
    events.push({ type: 'user/message', data: { source: { kind: 'user', clientTimeZone: 'Asia/Shanghai' } }, time: previousEndedAt - 9_000 })
    events.push({ type: 'assistant/message', data: {}, time: previousEndedAt })
    events.push({ type: 'turn/end', data: { turn: 1 }, time: previousEndedAt })
  }
  events.push({ type: 'turn/start', data: { turn: 2 }, time: FIXED - elapsed })
  events.push({ type: 'user/message', data: { source: { kind: 'user', clientTimeZone: 'Asia/Shanghai' } }, time: FIXED - elapsed })
  return { seq: events.length, eventAt: (index) => events[index] }
}

const at = (iso) => Date.parse(iso)
const cases = [
  ['第一轮', undefined],
  ['长任务', FIXED - 90 * 60_000, 87 * 60_000],
  ['3 分钟前', at('2026-12-01T08:02:00+08:00')],
  ['2 小时前（上午）', at('2026-12-01T06:05:00+08:00')],
  ['昨晚 23:40', at('2026-11-30T23:40:00+08:00')],
  ['今天凌晨 01:30', at('2026-12-01T01:30:00+08:00')],
  ['三天前', at('2026-11-28T08:05:00+08:00')],
]

for (const [label, endedAt, elapsed] of cases) {
  console.log(`\n=== ${label} ===`)
  console.log(contribution.text({ agent: { session: sessionAfter(endedAt, elapsed) } }))
}
