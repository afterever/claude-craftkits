import { test, expect, mock, type Engine } from 'claude-code/testing'
import type { On, SessionContextBreakdown } from 'claude-code'

import { fmtUsd } from './cost'
import { VERSION } from './version'

const breakdown: SessionContextBreakdown = {
  categories: [
    { name: 'System prompt', tokens: 3100, color: 'promptBorder', isDeferred: false, kind: 'used' },
    { name: 'Messages', tokens: 33400, color: 'permission', isDeferred: false, kind: 'used' },
    { name: 'Free space', tokens: 930500, color: 'promptBorder', isDeferred: false, kind: 'free' },
    { name: 'Autocompact buffer', tokens: 33000, color: 'inactive', isDeferred: false, kind: 'buffer' },
    { name: 'MCP tools (deferred)', tokens: 190000, color: 'inactive', isDeferred: true, kind: 'deferred' },
  ],
  totalTokens: 36500,
  maxTokens: 1_000_000,
  rawMaxTokens: 1_000_000,
  autocompactSource: 'auto',
  percentage: 4,
  gridRows: [],
  model: 'Opus 5.5',
  memoryFiles: [{ path: 'C:/bats/CLAUDE.md', type: 'Project', tokens: 900 }],
  mcpTools: [
    { name: 'mcp__notion__search', serverName: 'notion', tokens: 700, isLoaded: true },
    { name: 'mcp__notion__fetch', serverName: 'notion', tokens: 500, isLoaded: false },
    { name: 'mcp__gmail__send', serverName: 'gmail', tokens: 400, isLoaded: false },
  ],
  agents: [{ agentType: 'Explore', source: 'built-in', tokens: 120 }],
  skills: {
    totalSkills: 15,
    includedSkills: 14,
    tokens: 1500,
    skillFrontmatter: Array.from({ length: 15 }, (_, i) => ({ name: `skill-${i}`, source: 'plugin', tokens: 100 + i })),
  },
  slashCommands: { totalCommands: 9, includedCommands: 9, tokens: 300 },
  autoCompactThreshold: 967_000,
  isAutoCompactEnabled: true,
  apiUsage: null,
}

// The world beneath the plugin: a clock, a store, the count, the pane's open and close
function world(
  on: On,
  counted: string[],
  modes: string[][] = [],
  ran: string[][] = [],
  toasts: string[] = [],
  stored: Record<string, unknown> = {},
  compactions: (string | undefined)[] = [],
  // the session's cost ledger, when the test keeps one
  ledger?: { usd: number },
  // the plan's rate-limit windows, when the test is on a subscription
  limits: unknown[] = [],
  // what the engine's turn count answers: a number, or a throw for a failed call
  turns: () => number = () => 3,
) {
  const clock = mock.clock(on, { now: 100_000 })
  // the plugin's store, kept in `stored` so a test can read what was written
  on('store.get', async (_$, e) => ({ value: stored[e.key] }) as any)
  on('store.set', async (_$, e) => {
    stored[e.key] = e.value
    return { value: undefined } as any
  })
  on('session.cwd', async () => ({ value: 'C:/bats' }) as any)
  on('session.start', async () => ({ cwd: 'C:/bats' }))
  on('prompt.submit', async (_$, e) => ({ text: e.text }) as any)
  // a compaction that stands, its instructions kept for the test to read
  on('session.compact', async (_$, e) => {
    compactions.push(e.instructions)
    // the summarizer's request, billed to the ledger
    if (ledger) ledger.usd += 0.69
    return { messages: [{ role: 'user', text: 'summary', toolUses: [] }] } as any
  })
  on('command.register', async () => ({ value: {} }) as any)
  on('session.id', async () => ({ value: 'now' }) as any)
  on('session.turns', async () => ({ value: turns() }) as any)
  // a tool's result: as many characters as the call's `size` asks
  on('tool.call', async (_$, e) => {
    const size = Number((e as unknown as { size?: number }).size ?? 10)
    return { result: {}, text: 'x'.repeat(size) } as any
  })
  mock.env(on, { OS: 'Windows_NT' })
  on('process.run', async (_$, e) => {
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as any
  })
  on('ui.toast', async (_$, e) => {
    toasts.push(e.text)
    return { value: undefined } as any
  })
  on('session.usage', async ($, e) => {
    counted.push(e?.breakdown ?? 'none')
    return { value: { startedAt: 0, context: { window: 1_000_000, breakdown }, rateLimits: limits, ...(ledger ? { cost: { usd: ledger.usd } } : {}) } } as any
  })
  on('session.measure', async (_$, e) => ({ changed: e.changed }))
  on('ui.open', async () => ({ value: { isPlaced: true as const } }))
  on('ui.close', async () => ({ value: undefined }))
  // what draws beneath the band and the footer: the engine's footer is one node
  on('ui.render', { component: 'AbovePrompt' }, async ($, e) => h($.ui.resolve(e).Box, {}) as any)
  on('ui.render', { component: 'SessionMode' }, async ($, e) => {
    modes.push([...e.props.modes])
    return h($.ui.resolve(e).Box, { key: 'engine-footer' }) as any
  })
  return clock
}

const paneProps = (bodyColumns: number) => ({
  title: 'Context',
  isFocused: true,
  bodyColumns,
  placement: 'dock' as const,
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`pane draws the breakdown on ${surface}`, async ($, on) => {
    const counted: string[] = []
    const clock = world(on, counted)
    await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })
    await clock.settle()
    expect(counted).toEqual(['summary'])

    const ui = await $.ui.mount({ plugin: 'ctx', surface, component: 'Pane', requestId: 'ctx', props: paneProps(48) })
    expect(await ui.find({ text: 'Opus 5.5' })).toBeDefined()
    expect(await ui.find({ text: '4%' })).toBeDefined()
    expect(await ui.find({ text: '▲ auto-compact 967k' })).toBeUndefined()
    expect(await ui.find({ key: 'sec-mcp' })).toBeDefined()
    // only notion's loaded schema counts; the two deferred sit in the subtitle
    expect(await ui.find({ text: '    + 900 in 2 deferred, loaded on demand' })).toBeDefined()

    // the exact toggle counts with the token API, and keeps counting that way
    await ui.press({ key: 'ctx-exact' })
    expect(counted[counted.length - 1]).toBe('full')
    await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })
    await clock.settle()
    expect(counted[counted.length - 1]).toBe('full')

    // skills open: the top 12 and a "+3 more" line
    await ui.press({ key: 'sec-skills' })
    expect(await ui.find({ text: '    +3 more, 303' })).toBeDefined()
  })

  test(`pane fits a dock dragged narrow on ${surface}`, async ($, on) => {
    const clock = world(on, [])
    await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })
    await clock.settle()
    const ui = await $.ui.mount({ plugin: 'ctx', surface, component: 'Pane', requestId: 'ctx', props: paneProps(30) })
    if (surface === 'desktop') {
      // an Svg bar, 8 px a cell less a margin, carrying its own marker
      const bar = ((await ui.findAll({ type: 'Svg' })) as { props: { width?: number; source?: string } }[]).map(n => n.props).find(p => p.source?.includes('auto-compact 967k'))
      expect(bar).toBeDefined()
      expect(bar!.width).toBeLessThanOrEqual(30 * 8)
      return
    }
    const marker = (await ui.findAll({ type: 'Text', text: 'auto-compact 967k ▲' })).pop()
    expect(marker).toBeDefined()
    expect(marker!.text.length).toBeLessThanOrEqual(30)
  })

  test(`band shows the fill and the toggle on ${surface}`, async ($, on) => {
    const clock = world(on, [])
    await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })
    await clock.settle()
    const ui = await $.ui.mount({
      plugin: 'ctx',
      surface,
      component: 'AbovePrompt',
      props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} },
    })
    expect(await ui.find({ key: 'ctx-toggle' })).toBeDefined()
    expect(await ui.find({ text: '4%' })).toBeDefined()
    // the tokens hug the slash, and a dot parts them from the percent
    expect(await ui.find({ text: '36.5k/1M·' })).toBeDefined()
    // the engine's turn count, terse at 120 columns; the band no longer has a ctx word
    expect(await texts(ui)).toContain('·3t')
    expect(await texts(ui)).not.toContain('ctx')
  })
}

// Desktop draws a footer's tree but not the labels in `modes` (seen with ctx's
// own and waypoints' plan label, 2026-10-18), so the percent is a node. It is
// off until `/ctx footer on`: the band already shows the fill there
const footerMount = ($: Engine, surface: 'terminal' | 'desktop') =>
  $.ui.mount({ plugin: 'ctx', surface, component: 'SessionMode', props: { modes: ['auto'] } })

test('the footer is off by default: the engine’s footer alone, on both surfaces', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })
  await clock.settle()
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await footerMount($, surface)
    expect(await ui.find({ text: 'ctx 4%' })).toBeUndefined()
    expect(await ui.find({ key: 'engine-footer' })).toBeDefined()
    await ui.unmount()
  }
})

test('/ctx footer on draws ctx N% on desktop only, around the engine’s footer, and keeps it', async ($, on) => {
  const seen: string[][] = []
  const stored: Record<string, unknown> = {}
  const toasts: string[] = []
  const clock = world(on, [], seen, [], toasts, stored)
  await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })
  await clock.settle()
  await $.command.run({ command: 'ctx', args: 'footer on' } as any)
  expect(toasts).toContain('Footer on: ctx N% in the Desktop footer')
  expect(stored.footer).toBe(true)
  const desktop = await footerMount($, 'desktop')
  expect(await desktop.find({ text: 'ctx 4%' })).toBeDefined()
  expect(await desktop.find({ key: 'engine-footer' })).toBeDefined()
  await desktop.unmount()
  const terminal = await footerMount($, 'terminal')
  expect(await terminal.find({ text: 'ctx 4%' })).toBeUndefined()
  expect(await terminal.find({ key: 'engine-footer' })).toBeDefined()
  await terminal.unmount()
  // the labels in `modes` are left as the engine gave them
  expect(seen.every(m => m.length === 1 && m[0] === 'auto')).toBe(true)
  await $.command.run({ command: 'ctx', args: 'footer off' } as any)
  expect(stored.footer).toBe(false)
  const off = await footerMount($, 'desktop')
  expect(await off.find({ text: 'ctx 4%' })).toBeUndefined()
})

test('a new session remembers the footer switch', async ($, on) => {
  const clock = world(on, [], [], [], [], { footer: true })
  await $.session.start({ cwd: 'C:/bats', surface: 'desktop', isInteractive: true })
  await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['context'] })
  await clock.settle()
  const ui = await footerMount($, 'desktop')
  expect(await ui.find({ text: 'ctx 4%' })).toBeDefined()
})

const measure = (tokens: number) => ({ context: { window: 1_000_000, tokens }, rateLimits: [], changed: ['context' as const] })

test('the pane draws the trend from the turns the engine measured', async ($, on) => {
  const clock = world(on, [])
  for (const t of [20_000, 26_000, 30_000, 36_500]) await $.session.measure(measure(t))
  // a repeat reading (a refresh with no turn) adds nothing
  await $.session.measure(measure(36_500))
  await clock.settle()
  const ui = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  expect(await ui.find({ text: 'trend' })).toBeDefined()
  expect(await ui.find({ text: '▁▄▅' })).toBeDefined()
  expect(await ui.find({ text: '█' })).toBeDefined()
  // the engine's count of finished turns (the test world says 3), not the sparkline's steps
  expect(await ui.find({ text: '· 3 turns' })).toBeDefined()
  expect(await ui.find({ text: '+6.5k last turn · ~5.5k/turn' })).toBeDefined()
  // (967k - 36.5k) / 5.5k a turn
  expect(await ui.find({ text: '· ~170 turns to auto-compact' })).toBeDefined()
})

test('the band shows the last step beside its sparkline', async ($, on) => {
  const clock = world(on, [])
  for (const t of [20_000, 36_500]) await $.session.measure(measure(t))
  await clock.settle()
  const ui = await $.ui.mount({
    plugin: 'ctx',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} },
  })
  expect(await ui.find({ text: '+16.5k' })).toBeDefined()
})

test('a memory file opens with its default app', async ($, on) => {
  const ran: string[][] = []
  const toasts: string[] = []
  const clock = world(on, [], [], ran, toasts)
  await $.session.measure(measure(36_500))
  await clock.settle()
  const ui = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  await ui.press({ key: 'sec-memory' })
  await ui.press({ key: 'mem-0' })
  expect(ran).toEqual([['powershell', '-NoProfile', '-NonInteractive', '-Command', "Start-Process -FilePath 'C:/bats/CLAUDE.md'"]])
  expect(toasts).toEqual(['Opened …/bats/CLAUDE.md'])
})

const call = (tool: string, args: Record<string, unknown>) => ({ tool, ...args }) as any

test('a heavy result is toasted, listed, and forgotten after a compaction', async ($, on) => {
  const toasts: string[] = []
  const clock = world(on, [], [], [], toasts)
  await $.session.measure(measure(30_000))
  await clock.settle()
  await $.tool.call(call('Read', { file_path: 'C:/x/y/big.ts', size: 80_000 }))
  await $.tool.call(call('Grep', { pattern: 'atom', size: 8_000 }))
  // small ones never make the list
  await $.tool.call(call('Bash', { command: 'ls', size: 300 }))
  expect(toasts).toEqual(['Read …/y/big.ts added ~20k tokens'])

  const ui = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  await ui.press({ key: 'sec-eaters' })
  expect(await ui.find({ text: '    Read …/y/big.ts' })).toBeDefined()
  expect(await ui.find({ text: '  ~20k' })).toBeDefined()
  expect(await ui.find({ text: '    Grep "atom"' })).toBeDefined()
  expect(await ui.find({ text: '    Bash ls' })).toBeUndefined()
  // the running turn is already in the engine's count (3), so the result is that turn's
  expect(await ui.find({ text: 't3' })).toBeDefined()
  expect(await ui.find({ text: 't4' })).toBeUndefined()

  // the window fell from 30k to 5k: what was eaten is gone
  await $.session.measure(measure(5_000))
  await clock.settle()
  expect(await ui.find({ text: '    Read …/y/big.ts' })).toBeUndefined()
})

test('unused servers carry their idle streak across sessions', async ($, on) => {
  const log = {
    sessions: [1, 2, 3, 4, 5].map(i => ({ id: 'old' + i, loaded: { notion: 700 }, used: [] as string[] })),
  }
  const stored: Record<string, unknown> = { 'project:C:/bats': log }
  const clock = world(on, [], [], [], [], stored)
  await $.session.start({ cwd: 'C:/bats', surface: 'terminal', isInteractive: true })
  await $.session.measure(measure(30_000))
  await clock.settle()
  const ui = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(60) })
  await ui.press({ key: 'sec-dead' })
  expect(await ui.find({ text: '    notion' })).toBeDefined()
  expect(await ui.find({ text: 'idle 6 sessions' })).toBeDefined()
  expect(await ui.find({ text: '    skills  0 of 15 used' })).toBeDefined()
  // this session's line went into the project's log
  const saved = stored['project:C:/bats'] as typeof log
  expect(saved.sessions[saved.sessions.length - 1]).toEqual({ id: 'now', loaded: { notion: 700 }, used: [], requests: 0, misses: 0 })

  // a call clears it, and the skill and agent counts follow theirs
  await $.tool.call(call('mcp__notion__search', {}))
  await $.tool.call(call('Skill', { skill: 'skill-3' }))
  await $.tool.call(call('Agent', { subagent_type: 'Explore', description: 'look' }))
  expect(await ui.find({ text: '    notion' })).toBeUndefined()
  expect(await ui.find({ text: '    skills  1 of 15 used' })).toBeDefined()
  expect(await ui.find({ text: '    agents  1 of 1 used' })).toBeDefined()
})

test('auto-compact warns once per step, and the band wears the badge', async ($, on) => {
  const toasts: string[] = []
  const clock = world(on, [], [], [], toasts)
  for (const t of [300_000, 400_000, 500_000, 800_000]) {
    await $.session.measure(measure(t))
    await clock.settle()
  }
  expect(toasts).toEqual([
    'Auto-compact is coming: ~6 turns left (400k / 967k). /ctx compact keeps what matters.',
    'Auto-compact is close: ~2 turns left (800k / 967k). /ctx compact keeps what matters.',
  ])
  const band = await $.ui.mount({
    plugin: 'ctx',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} },
  })
  const badge = (await band.findAll({ type: 'Text', text: '⚠ ~2 turns' })).pop()
  expect(badge?.props.color).toBe('error')
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  expect(await pane.find({ text: '⚠ Auto-compact is close · c compacts on your terms' })).toBeDefined()
})

test('compact keeps the files and requests, toasts the drop, marks the sparkline', async ($, on) => {
  const toasts: string[] = []
  const compactions: (string | undefined)[] = []
  const clock = world(on, [], [], [], toasts, {}, compactions)
  await $.session.measure(measure(100_000))
  await $.session.measure(measure(150_000))
  await clock.settle()
  await $.prompt.submit({ text: 'fix the  bug\nin fmt', wait: false, origin: { kind: 'composer' } })
  await $.prompt.submit({ text: '/ctx', wait: false, origin: { kind: 'composer' } })
  await $.tool.call(call('Edit', { file_path: 'C:/x/fmt.ts', old_string: 'a', new_string: 'b' }))
  await $.tool.call(call('Read', { file_path: 'C:/x/other.ts' }))

  const ui = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  await ui.press({ key: 'ctx-compact' })
  await clock.settle()
  expect(compactions).toHaveLength(1)
  const keep = compactions[0]!
  expect(keep).toContain('[ctx keep]')
  expect(keep).toContain('C:/x/fmt.ts')
  expect(keep).not.toContain('other.ts')
  expect(keep).toContain('1. "fix the bug in fmt"')
  expect(keep).not.toContain('/ctx')
  expect(toasts).toEqual(['Compacting…', 'Compacted 150k → ~36.5k (−113.5k)'])

  // the next reading carries the mark: one glyph in the compaction color
  await $.session.measure(measure(30_000))
  await $.session.measure(measure(42_000))
  await clock.settle()
  // in the water's colour (0.8.0); the Messages row's bar run and swatch are not bold
  const lit = (await ui.findAll({ type: 'Text' })).filter(t => t.props.color === '#9fa8e0' && t.props.bold)
  expect(lit).toHaveLength(1)
  expect(lit[0]!.text).toBe('▁')
})

test('autokeep adds the keep instructions to every compaction, once', async ($, on) => {
  const compactions: (string | undefined)[] = []
  const clock = world(on, [], [], [], [], {}, compactions)
  await $.session.measure(measure(300_000))
  await clock.settle()
  const ui = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  // the engine's own compaction, as it raises it: the messages it is about to fold
  const auto = { trigger: 'auto' as const, instructions: 'mine', messages: [{ role: 'user' as const, text: 'hi', toolUses: [] }] }
  // off: a compaction passes as given
  await $.session.compact(auto)
  await ui.press({ key: 'ctx-autokeep' })
  expect(await ui.find({ key: 'ctx-autokeep' })).toMatchObject({ props: { label: '◉ autokeep' } })
  await $.session.compact(auto)
  // the mod's own compact is not given them twice
  await ui.press({ key: 'ctx-compact' })
  await clock.settle()
  expect(compactions[0]).toBe('mine')
  expect(compactions[1]!.startsWith('mine\n\n[ctx keep]')).toBe(true)
  expect(compactions[2]!.split('[ctx keep]')).toHaveLength(2)
})

// Opus 5.5's list prices, $ per million tokens: input 4 (output 5x), cache read 0.20, 1-hour write 8
type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number; model: string }
const priced = (x: Usage) => ((x.input_tokens + 5 * x.output_tokens) * 4 + x.cache_read_input_tokens * 0.2 + x.cache_creation_input_tokens * 8) / 1e6
const u = (input: number, output: number, read: number, write: number, model = 'claude-opus-5-5'): Usage => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  model,
})

// The engine beneath the turn events: each request answers with the next usage queued
function turns(on: On, queue: Usage[]) {
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: queue.shift() ?? null }
  })
  on('turn.complete', async () => ({ text: '' }))
}

type Step = { usage: Usage; agentId?: string; extra?: number }
let turnNo = 0

// One main-loop turn as a session runs it: start, the requests, the ledger
// billing them (plus any `extra` a subagent or a tool's model call cost), the end
async function runTurn($: any, queue: Usage[], ledger: { usd: number }, tokens: number, steps: Step[]) {
  const turnId = 't' + ++turnNo
  await $.turn.start({ text: 'go', turnId })
  for (const [index, s] of steps.entries()) {
    queue.push(s.usage)
    const st = $.turn.step({ turnId, index, model: s.usage.model, messageCount: 3, ...(s.agentId ? { agentId: s.agentId } : {}) })
    for await (const _ of st) void _
    ledger.usd += priced(s.usage) + (s.extra ?? 0)
    if (s.agentId) await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'sub', agentId: s.agentId, reason: 'answer' })
  }
  await $.session.measure({ context: { window: 1_000_000, tokens }, rateLimits: [], cost: { usd: ledger.usd }, changed: ['context', 'cost'] })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
}

// Three clean turns: enough for the ledger to teach the model's prices
async function teach($: any, queue: Usage[], ledger: { usd: number }) {
  await runTurn($, queue, ledger, 210_000, [{ usage: u(3, 800, 200_000, 6_000) }, { usage: u(3, 400, 206_000, 2_000) }])
  await runTurn($, queue, ledger, 224_000, [{ usage: u(5, 2_000, 210_000, 12_000) }])
  await runTurn($, queue, ledger, 228_000, [{ usage: u(3, 300, 222_000, 1_000) }, { usage: u(3, 300, 223_000, 500) }, { usage: u(3, 600, 224_000, 3_000) }])
}

const bandProps = (bodyColumns: number) => ({ hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns, scroll: { offset: 0, bodyRows: 10 }, view: {} })
const texts = async (ui: any) => ((await ui.findAll({ type: 'Text' })) as { text: string }[]).map(t => t.text)

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the band shows what the last turn cost on ${surface}`, async ($, on) => {
    const ledger = { usd: 0 }
    const queue: Usage[] = []
    const clock = world(on, [], [], [], [], {}, [], ledger)
    turns(on, queue)
    await $.session.measure(measure(200_000))
    await clock.settle()
    const band = await $.ui.mount({ plugin: 'ctx', surface, component: 'AbovePrompt', props: bandProps(120) })
    // no turn yet: nothing to say
    expect((await texts(band)).some(t => t.startsWith('+$'))).toBe(false)

    await runTurn($, queue, ledger, 210_000, [{ usage: u(3, 800, 200_000, 6_000) }, { usage: u(3, 400, 206_000, 2_000) }])
    const spent = priced(u(3, 800, 200_000, 6_000)) + priced(u(3, 400, 206_000, 2_000))
    expect(await band.find({ text: '+' + fmtUsd(spent) })).toBeDefined()
    expect(await band.find({ text: '·2r' })).toBeDefined()
  })
}

test('a turn with a subagent shows its share once the prices are learned', async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  const clock = world(on, [], [], [], [], {}, [], ledger)
  turns(on, queue)
  await teach($, queue, ledger)
  // a subagent on another model, billed in the same turn
  const sub = u(10, 2_000, 40_000, 20_000, 'claude-haiku-4-5')
  const subCost = 0.31
  const main = [u(3, 500, 228_000, 2_000), u(3, 500, 230_000, 2_000)]
  await runTurn($, queue, ledger, 232_000, [{ usage: main[0]! }, { usage: sub, agentId: 'a1', extra: subCost - priced(sub) }, { usage: main[1]! }])
  await clock.settle()

  const band = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'AbovePrompt', props: bandProps(120) })
  expect(await band.find({ text: '·⑂~$0.31' })).toBeDefined()
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(60) })
  const all = await texts(pane)
  const total = priced(main[0]!) + priced(main[1]!) + subCost
  expect(all).toContain(`last turn +${fmtUsd(total)} (2 requests · 1 subagent ~$0.31 · cache 99% hit)`)
  // the session's ledger, with the turn as its share
  // (three Texts, so the amount can be green on its own)
  expect(all).toContain('session ')
  expect(all).toContain(fmtUsd(ledger.usd))
  expect(all).toContain(` · last turn was ${Math.round((total / ledger.usd) * 100)}% of it`)
  expect((await pane.findAll({ type: 'Text', text: fmtUsd(ledger.usd) })).some(t => (t as any).props?.color === 'success')).toBe(true)
  // the foot of the pane names the mod's version
  expect(all).toContain(`ctx v${VERSION}`)
  // 232k re-read at $0.20 a million, 8 requests over 4 turns
  expect(all.some(t => t.startsWith('carrying ~$0.05/request · ~$0.09/turn'))).toBe(true)
})

test('a cache miss is shown as it happened, and an idle cache as likely expired', async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  const clock = world(on, [], [], [], [], {}, [], ledger)
  turns(on, queue)
  await teach($, queue, ledger)
  // back after 20 minutes and still cached: the cache lives an hour
  await clock.advance(20 * 60_000)
  await runTurn($, queue, ledger, 230_000, [{ usage: u(3, 500, 228_000, 2_000) }])
  // a request that wrote everything afresh
  await runTurn($, queue, ledger, 232_000, [{ usage: u(3, 500, 0, 231_000) }])
  await clock.settle()
  let pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(60) })
  expect(await texts(pane)).toContain('● cache miss: a request wrote 231k fresh · ~$1.85')
  expect((await texts(pane)).some(t => t.startsWith('⚠ cache likely expired'))).toBe(false)

  await pane.unmount()
  await clock.advance(65 * 60_000)
  pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(60) })
  const all = await texts(pane)
  expect(all).toContain('⚠ cache likely expired · idle 1h 5m')
  expect(all).toContain('  next request re-writes 232k ≈ ~$1.86 (warm ~$0.05)')
})

test('a compaction is priced from the ledger, and the plan before it from the learned prices', async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  const toasts: string[] = []
  const clock = world(on, [], [], [], toasts, {}, [], ledger)
  turns(on, queue)
  await teach($, queue, ledger)
  await runTurn($, queue, ledger, 600_000, [{ usage: u(3, 500, 228_000, 370_000) }])
  await runTurn($, queue, ledger, 602_000, [{ usage: u(3, 500, 600_000, 2_000) }])
  await clock.settle()
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(60) })
  // after: everything but the 33.4k of messages (3.1k), plus an 8k summary
  const plan = (await texts(pane)).find(t => t.startsWith('compact now saves'))
  expect(plan).toBe('compact now saves ~$0.12/request · ~$0.37 once · pays back in ~4 requests')

  await pane.press({ key: 'ctx-compact' })
  await clock.settle()
  expect(toasts[toasts.length - 1]).toBe('Compacted 602k → ~36.5k (−565.5k) · summary $0.69 · now ~$0.007/request (was ~$0.12)')
})

test('an idle server is priced by the requests and misses each session logged', async ($, on) => {
  const log = {
    sessions: [
      { id: 'old1', loaded: { notion: 700 }, used: [] as string[] },
      { id: 'old2', loaded: { notion: 700 }, used: [] as string[], requests: 2_000, misses: 10 },
    ],
  }
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  const clock = world(on, [], [], [], [], { 'project:C:/bats': log }, [], ledger)
  turns(on, queue)
  await $.session.start({ cwd: 'C:/bats', surface: 'terminal', isInteractive: true })
  await teach($, queue, ledger)
  await $.turn.start({ text: 'go', turnId: 'next' })
  await clock.settle()
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(60) })
  await pane.press({ key: 'sec-dead' })
  // old2: 700 x (2000 reads at $0.20 + 10 writes at $8) per million = $0.336; this session adds
  // under a tenth of a cent; old1 logged neither
  expect(await pane.find({ text: '      ~$0.34 so far · ~$0.17/session' })).toBeDefined()
})

test('cost off takes every dollar figure away', async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  const stored: Record<string, unknown> = {}
  const toasts: string[] = []
  const clock = world(on, [], [], [], toasts, stored, [], ledger)
  turns(on, queue)
  await teach($, queue, ledger)
  await clock.settle()
  const band = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'AbovePrompt', props: bandProps(120) })
  expect((await texts(band)).some(t => t.startsWith('+$'))).toBe(true)
  // the learned prices are kept for later sessions
  expect((stored.costSamples as unknown[]).length).toBe(2)
  await $.command.run({ command: 'ctx', args: 'cost off' } as any)
  expect(toasts).toContain('Cost off: tokens only')
  expect(stored.cost).toBe(false)
  expect((await texts(band)).some(t => t.startsWith('+$'))).toBe(false)
  // nor does the pane keep the session total
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(60) })
  expect((await texts(pane)).some(t => t.startsWith('session '))).toBe(false)
})

test("a fresh session's first turn writes the prompt afresh, and nothing calls it a miss", async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  const clock = world(on, [], [], [], [], {}, [], ledger)
  turns(on, queue)
  await runTurn($, queue, ledger, 47_000, [{ usage: u(3, 500, 0, 45_000) }, { usage: u(3, 300, 45_000, 2_000) }])
  await clock.settle()
  const band = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'AbovePrompt', props: bandProps(130) })
  const shown = await texts(band)
  expect(shown.some(t => t.startsWith('+$'))).toBe(true)
  expect(shown.some(t => t.includes('●'))).toBe(false)
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(60) })
  expect((await texts(pane)).some(t => t.startsWith('● cache miss'))).toBe(false)
})

// The plan's pace: windows that end this far from the test clock's now
const NOW = 100_000
const HOUR = 3_600_000
const win = (kind: string, used: number, left: number) => ({ kind, percentUsed: used, resetsAt: new Date(NOW + left).toISOString() })
const subscription = () => [win('five_hour', 25, 3 * HOUR + 40 * 60_000), win('seven_day', 22, 4 * 24 * HOUR + 16 * HOUR)]
// the color of the Text that says exactly this (a find matches within a Text: `$0.01` is also in `+$0.01`)
const colorOf = async (ui: any, text: string) =>
  ((await ui.findAll({ type: 'Text' })) as { text: string; props: { color?: string } }[]).find(t => t.text === text)?.props.color
// the desktop hands the band no width
const bandAt = (surface: 'terminal' | 'desktop', columns: number) =>
  surface === 'desktop' ? { ...bandProps(columns), bodyColumns: undefined } : bandProps(columns)

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the band draws the plan's pace beside the toggle on ${surface}`, async ($, on) => {
    const clock = world(on, [], [], [], [], {}, [], undefined, subscription())
    // the windows the engine reports as the session starts
    await $.session.start({ cwd: 'C:/bats', surface, isInteractive: true })
    await clock.settle()
    const band = await $.ui.mount({ plugin: 'ctx', surface, component: 'AbovePrompt', props: bandAt(surface, 160) as any })
    // 3h40m of 5h left is 27% gone, 4d16h of 7d is 33% gone: 2 and 11 behind an even spend
    const shown = await texts(band)
    for (const piece of ['🐾 ', '25%', ' (3h 40m/', '-2%', ' · ', '22%', ' (4d 16h/', '-11%']) expect(shown).toContain(piece)
    // under an even spend: green, as is the percent while the window is mostly unused
    expect(await colorOf(band, '-2%')).toBe('success')
    expect(await colorOf(band, '25%')).toBe('success')
    // the pace sits with the toggle, in the group at the band's right edge
    expect(await band.find({ key: 'ctx-pace' })).toBeDefined()
    expect(await band.find({ key: 'ctx-toggle' })).toBeDefined()
  })
}

test("a window's colors follow the HUD: the delta by its value, the percent by how much is used", async ($, on) => {
  const clock = world(on, [], [], [], [])
  // 80% used with 2h of 5h left is 60% gone: 20 over, and the percent past 75; the week is 4 under
  await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [win('five_hour', 80, 2 * HOUR), win('seven_day', 10, 6 * 24 * HOUR)] as any, changed: ['rateLimits'] })
  await clock.settle()
  const band = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'AbovePrompt', props: bandProps(160) })
  expect(await colorOf(band, '+20%')).toBe('error')
  expect(await colorOf(band, '80%')).toBe('warning')
  expect(await colorOf(band, '-4%')).toBe('success')
  expect(await colorOf(band, '10%')).toBe('success')
})

test('the pace shrinks with the band: no countdown, the deltas alone, then nothing', async ($, on) => {
  const clock = world(on, [], [], [], [], {}, [], undefined, subscription())
  await $.session.start({ cwd: 'C:/bats', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const at = async (columns: number) => texts(await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'AbovePrompt', props: bandProps(columns) }))
  const full = await at(130)
  expect(full).toContain(' (3h 40m/')
  const short = await at(100)
  expect(short).toContain('25%')
  expect(short.some(t => t.includes('3h 40m'))).toBe(false)
  expect(short).toContain('-2%')
  const delta = await at(80)
  expect(delta).toContain('🐾 ')
  expect(delta).toContain('-2%')
  expect(delta).not.toContain('25%')
  const none = await at(79)
  expect(none).not.toContain('🐾 ')
  expect(none).not.toContain('-2%')
})

// Seen live on Desktop, 0.8.6: in a narrow Code tab the band drew as if 80 columns were 200, and
// its trailing pieces ran over the pace. Desktop sends no bodyColumns, so the band reads the viewport
test('the Desktop band narrows with its viewport, like the terminal band', async ($, on) => {
  const clock = world(on, [], [], [], [], {}, [], undefined, subscription())
  await $.session.start({ cwd: 'C:/bats', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const at = async (columns?: number) => {
    const band = await $.ui.mount({
      plugin: 'ctx',
      surface: 'desktop',
      component: 'AbovePrompt',
      props: bandAt('desktop', 120) as any,
      ...(columns ? { viewport: { columns, rows: 40 } } : {}),
    })
    return texts(band)
  }
  // a wide tab: the countdown; a narrow one: the deltas alone; a very narrow one: no pace
  expect(await at(150)).toContain(' (3h 40m/')
  const narrow = await at(97)
  expect(narrow.some(t => t.includes('3h 40m'))).toBe(false)
  expect(narrow).toContain('-2%')
  expect(narrow).not.toContain('25%')
  const tiny = await at(60)
  expect(tiny).not.toContain('🐾 ')
  // unmeasured: the old behaviour, the full pace
  expect(await at()).toContain(' (3h 40m/')
})

test('the windows move with each response and the countdown with each minute', async ($, on) => {
  const clock = world(on, [], [], [], [])
  const band = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'AbovePrompt', props: bandProps(160) })
  // nothing before a response has reported a window
  expect(await band.find({ key: 'ctx-pace' })).toBeUndefined()
  await $.session.measure({ context: { window: 1_000_000 }, rateLimits: subscription() as any, changed: ['rateLimits'] })
  await clock.settle()
  expect(await texts(band)).toContain(' (3h 40m/')
  // the minute tick redraws the band: the countdown, with no response in between
  await clock.advance(60_000)
  expect(await texts(band)).toContain(' (3h 39m/')
  expect((await texts(band)).includes(' (3h 40m/')).toBe(false)
  // a later response moves the percent
  await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [win('five_hour', 31, 3 * HOUR + 39 * 60_000), subscription()[1]] as any, changed: ['rateLimits'] })
  await clock.settle()
  expect(await texts(band)).toContain('31%')
})

test('an API account sees its session total where a subscription sees the pace', async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  const clock = world(on, [], [], [], [], {}, [], ledger)
  turns(on, queue)
  await runTurn($, queue, ledger, 210_000, [{ usage: u(3, 800, 200_000, 6_000) }, { usage: u(3, 400, 206_000, 2_000) }])
  await clock.settle()
  const band = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'AbovePrompt', props: bandProps(160) })
  const shown = await texts(band)
  expect(shown).toContain('session ')
  expect(shown).toContain(fmtUsd(ledger.usd))
  expect(await colorOf(band, fmtUsd(ledger.usd))).toBe('success')
  expect(shown).not.toContain('🐾 ')
  // the total is a dollar figure: `/ctx cost off` takes it away
  await $.command.run({ command: 'ctx', args: 'cost off' } as any)
  expect(await texts(band)).not.toContain('session ')
  expect(await band.find({ key: 'ctx-pace' })).toBeUndefined()
})

test('cost off leaves the pace, which is a percent and not a dollar', async ($, on) => {
  const clock = world(on, [], [], [], [], {}, [], { usd: 3 }, subscription())
  await $.session.start({ cwd: 'C:/bats', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const band = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'AbovePrompt', props: bandProps(160) })
  expect(await texts(band)).toContain('25%')
  await $.command.run({ command: 'ctx', args: 'cost off' } as any)
  expect(await texts(band)).toContain('25%')
})

test("a gateway's spend limit shows as a percent, with no pace", async ($, on) => {
  const clock = world(on, [], [], [], [])
  await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [{ kind: 'spend_limit', percentUsed: 34 }] as any, changed: ['rateLimits'] })
  await clock.settle()
  const band = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'AbovePrompt', props: bandProps(160) })
  expect(await texts(band)).toContain('spend ')
  expect(await texts(band)).toContain('34%')
  expect((await texts(band)).includes('🐾 ')).toBe(false)
})

// 0.8.0, the look: the band's bar is a Tide client on the terminal, Text when nothing moves
const tides = async (ui: any) =>
  ((await ui.findAll({ type: 'Client' })) as { props: { module?: string; width?: number; props?: any } }[])
    .map(n => n.props)
    .filter(p => p.module?.endsWith('tide.tsx'))
const barTide = async (ui: any) => (await tides(ui)).find(p => (p.width ?? 0) >= 8)
// the bar's runs (a find hands back no hover): the Texts made only of bar glyphs
const BAR_GLYPHS = /^[█▏▎▍▌▋▊▉≈~·░]+$/
const barRuns = async (ui: any) => ((await ui.findAll({ type: 'Text' })) as { text: string; props: { color?: string } }[]).filter(t => BAR_GLYPHS.test(t.text))
const barText = async (ui: any) => (await barRuns(ui)).map(t => t.text).join('')
const mountBand = ($: Engine, cols = 120) => $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'AbovePrompt', props: bandProps(cols) })

test('the band draws its bar as one 16-cell Tide client', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const tide = await barTide(await mountBand($))
  expect(tide?.width).toBe(16)
  expect(tide?.props.cells).toHaveLength(16)
  expect(tide?.props.cells.map((c: { ch: string }) => c.ch).join('')).toBe('██≈~~~~~~~~~~~~░')
  // the foam laps at subtle; nothing drifts
  expect(tide?.props.lap).toHaveLength(2)
  expect(tide?.props.level).toBe('subtle')
})

test('a wide band draws a longer bar, so a near-empty window overstates less', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  // the step each band width takes: 16 to 129 columns, 24 from 130, 48 from 160, 64 from 200, 96 from 240
  for (const [cols, width] of [[129, 16], [130, 24], [160, 48], [200, 64], [240, 96]] as const) {
    const band = await mountBand($, cols)
    const tide = await barTide(band)
    expect(tide?.width).toBe(width)
    expect(tide?.props.cells).toHaveLength(width)
    await band.unmount()
  }
})

test('a standing warning keeps the bar at 16 until the band has room for the badge too', async ($, on) => {
  const clock = world(on, [])
  for (const t of [300_000, 400_000, 500_000, 800_000]) await $.session.measure(measure(t))
  await clock.settle()
  const narrow = await mountBand($, 239)
  expect((await barTide(narrow))?.width).toBe(16)
  await narrow.unmount()
  expect((await barTide(await mountBand($, 240)))?.width).toBe(96)
})

test('under 70 columns the bar is 8 cells', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  expect((await barTide(await mountBand($, 60)))?.props.cells).toHaveLength(8)
})

test('animation off draws the bar as Text and mounts no Client', { options: { animation: 'off' } }, async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const band = await mountBand($)
  expect(await tides(band)).toEqual([])
  expect(await barText(band)).toBe('██≈~~~~~~~~~~~~░')
})

test('palette claude draws engine colours and dots, and nothing moves', { options: { palette: 'claude' } }, async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const band = await mountBand($)
  expect(await tides(band)).toEqual([])
  expect(await barText(band)).toBe('██·············░')
  // System prompt and Messages, each a whole cell in the engine's own colour
  expect((await barRuns(band)).filter(t => t.text === '█').map(t => t.props.color)).toEqual(['promptBorder', 'permission'])
})

test("follow takes agent-pulse's palette from the config rows", async ($, on) => {
  const clock = world(on, [])
  on('config.list', async () => ({ value: [{ key: 'agent-pulse.palette', value: 'mono' }] }) as any)
  await $.session.start({ cwd: 'C:/bats', surface: 'terminal', isInteractive: true })
  await $.session.measure(measure(36_500))
  await clock.settle()
  expect(await barText(await mountBand($))).toBe('██·············░')
})

test('a turn that grows the window passes a growth glow once', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await $.session.measure(measure(60_000))
  await clock.settle()
  const g = (await barTide(await mountBand($)))?.props.growth
  expect(g?.id).toBe(1)
  expect(g?.to - g?.from).toBeGreaterThan(0)
  await clock.advance(1900)
  expect((await barTide(await mountBand($)))?.props.growth).toBeUndefined()
})

test('a compaction passes a sweep at full only', { options: { animation: 'full' } }, async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(150_000))
  await $.session.measure(measure(30_000))
  await clock.settle()
  const t = await barTide(await mountBand($))
  expect(t?.props.sweep?.id).toBe(1)
  expect(t?.props.drift).toBeDefined()
})

test('subtle never sweeps', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(150_000))
  await $.session.measure(measure(30_000))
  await clock.settle()
  expect((await barTide(await mountBand($)))?.props.sweep).toBeUndefined()
})

test('near auto-compact the foam breathes, and the badge and the turn count both draw', async ($, on) => {
  const clock = world(on, [])
  for (const t of [300_000, 400_000, 500_000, 800_000]) await $.session.measure(measure(t))
  await clock.settle()
  const band = await mountBand($)
  // the only Tide client is the bar: no 3-cell word beside it
  expect((await tides(band)).some(p => p.width === 3)).toBe(false)
  const bar = await barTide(band)
  expect(bar?.props.breathe.at).toEqual([bar?.props.edge])
  // the foam breathes in the hot colour: one full breath of 20 steps, red at its peak (the word's old test)
  expect(bar?.props.breathe.colors).toHaveLength(20)
  expect(bar?.props.breathe.colors[10]).toBe('#ff5c5c')
  const all = await texts(band)
  expect(all.some(t => t.startsWith('⚠'))).toBe(true)
  expect(all).toContain('·3t')
})

test('closer to auto-compact than that is amber, not red: the foam breathes the first heat colour', async ($, on) => {
  const clock = world(on, [])
  // 850k of the 967k threshold is 88% filled: near, by the fill alone (no history to set a pace)
  await $.session.measure(measure(850_000))
  await clock.settle()
  const bar = await barTide(await mountBand($))
  expect(bar?.props.breathe.colors).toHaveLength(20)
  expect(bar?.props.breathe.colors[10]).toBe('#f6d36b')
})

test('the band starts with a brain and has no ctx word', async ($, on) => {
  const clock = world(on, [])
  const count = async (band: any, text: string) => ((await band.findAll({ type: 'Text', text })) as any[]).length
  // before the first reading the band says Context, with no brain
  const empty = await mountBand($)
  expect(await count(empty, '🧠')).toBe(0)
  expect(await texts(empty)).not.toContain('ctx')
  await empty.unmount()
  await $.session.measure(measure(36_500))
  await clock.settle()
  const calm = await mountBand($)
  expect(await count(calm, '🧠')).toBe(1)
  expect(await texts(calm)).not.toContain('ctx')
  await calm.unmount()
  // near auto-compact the brain stays, and still no word
  for (const t of [300_000, 400_000, 500_000, 800_000]) await $.session.measure(measure(t))
  await clock.settle()
  const hot = await mountBand($)
  expect(await count(hot, '🧠')).toBe(1)
  expect(await texts(hot)).not.toContain('ctx')
})

test("the band's turn count follows the width", async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const at = async (cols: number) => texts(await mountBand($, cols))
  expect(await at(100)).not.toContain('·3t')
  expect(await at(119)).not.toContain('·3t')
  expect(await at(120)).toContain('·3t')
  expect(await at(160)).toContain('·3t')
  const wide = await at(200)
  expect(wide).toContain('3 turns')
  expect(wide).not.toContain('·3t')
})

test('the count follows the engine between turns: a new prompt moves it with no other redraw', async ($, on) => {
  let n = 3
  const clock = world(on, [], [], [], [], {}, [], undefined, [], () => n)
  await $.session.measure(measure(36_500))
  await clock.settle()
  const band = await mountBand($)
  expect(await texts(band)).toContain('·3t')
  n = 4
  await $.prompt.submit({ text: 'next' } as any)
  await clock.settle()
  expect(await texts(band)).toContain('·4t')
})

test('no turns, no count', async ($, on) => {
  const clock = world(on, [], [], [], [], {}, [], undefined, [], () => 0)
  await $.session.measure(measure(36_500))
  await clock.settle()
  expect((await texts(await mountBand($, 200))).some(t => /\bturns?\b|·\dt/.test(t))).toBe(false)
})

test('a failing turn count leaves the rest of the band', async ($, on) => {
  const clock = world(on, [], [], [], [], {}, [], undefined, [], () => {
    throw new Error('no count')
  })
  await $.session.measure(measure(36_500))
  await clock.settle()
  const band = await mountBand($)
  expect(await band.find({ key: 'ctx-toggle' })).toBeDefined()
  expect(await band.find({ text: '4%' })).toBeDefined()
  expect((await texts(band)).some(t => /·\dt/.test(t))).toBe(false)
})

test('the turn count stays with dollars off: it is a count, not money', async ($, on) => {
  let n = 3
  const clock = world(on, [], [], [], [], {}, [], { usd: 3 }, [], () => n)
  await $.session.start({ cwd: 'C:/bats', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const band = await mountBand($)
  expect(await texts(band)).toContain('·3t')
  await $.command.run({ command: 'ctx', args: 'cost off' } as any)
  expect(await texts(band)).toContain('·3t')
  // the band still redraws with dollars off: a new prompt moves the count it shows
  n = 4
  await $.prompt.submit({ text: 'next' } as any)
  await clock.settle()
  expect(await texts(band)).toContain('·4t')
})

// Desktop sends no bodyColumns, so the band's width is the viewport less its frame (10 columns):
// the count appears from 120 columns, so a viewport of 130, and not at 129
test("the Desktop band draws the turn count from its viewport's 120 columns", async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const at = async (columns: number) =>
    texts(await $.ui.mount({ plugin: 'ctx', surface: 'desktop', component: 'AbovePrompt', props: bandAt('desktop', 120) as any, viewport: { columns, rows: 40 } }))
  expect(await at(130)).toContain('·3t')
  expect(await at(129)).not.toContain('·3t')
})

// 0.9.1: the session's requests ride in the turn item. `teach` runs 3 turns of 2, 1 and 3 requests
test("the session's requests join the turn count from 180 columns, spelled out from 200", async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  const clock = world(on, [], [], [], [], {}, [], ledger)
  turns(on, queue)
  await $.session.measure(measure(200_000))
  await clock.settle()
  await teach($, queue, ledger)
  await clock.settle()
  const at = async (cols: number) => texts(await mountBand($, cols))
  // below 180 the count is as it was: the turns alone
  const narrow = await at(179)
  expect(narrow).toContain('·3t')
  expect(narrow.some(t => /\/\dr/.test(t))).toBe(false)
  expect(await at(180)).toContain('·3t/6r')
  expect(await at(199)).toContain('·3t/6r')
  const wide = await at(200)
  expect(wide).toContain('3 turns · 6 requests')
  // the last turn's own `·3r` stays where it was, in the cost suffix
  expect(wide).toContain('·3r')
})

// The engine counts a prompt the moment it is sent, ctx only when the turn ends (0.9.2)
test('the request total stays, and climbs, while a turn runs', async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  let n = 3
  const clock = world(on, [], [], [], [], {}, [], ledger, [], () => n)
  turns(on, queue)
  await $.session.measure(measure(200_000))
  await clock.settle()
  await teach($, queue, ledger)
  await clock.settle()
  const band = await mountBand($, 200)
  n = 4
  await $.prompt.submit({ text: 'next' } as any)
  await $.turn.start({ text: 'next', turnId: 'running' })
  await clock.settle()
  expect(await texts(band)).toContain('4 turns · 6 requests')
  queue.push(u(3, 300, 227_000, 500))
  for await (const _ of $.turn.step({ turnId: 'running', index: 0, model: 'claude-opus-5-5', messageCount: 3 })) void _
  await clock.settle()
  expect(await texts(band)).toContain('4 turns · 7 requests')
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  expect(await pane.find({ text: '· 4 turns · 7 requests' })).toBeDefined()
})

test('a session ctx saw only part of shows the engine’s turns and no request total', async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  // the engine counts 5 turns; ctx watched 3 of them (a resumed session, a mod installed mid-session)
  const clock = world(on, [], [], [], [], {}, [], ledger, [], () => 5)
  turns(on, queue)
  await $.session.measure(measure(200_000))
  await clock.settle()
  await teach($, queue, ledger)
  await clock.settle()
  const band = await texts(await mountBand($, 190))
  expect(band).toContain('·5t')
  expect(band.some(t => /\/\dr/.test(t))).toBe(false)
  const wide = await texts(await mountBand($, 200))
  expect(wide).toContain('5 turns')
  expect(wide.some(t => t.includes('requests'))).toBe(false)
})

test('the pane leaves the requests out when ctx missed turns the engine counted', async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  const clock = world(on, [], [], [], [], {}, [], ledger, [], () => 5)
  turns(on, queue)
  await $.session.measure(measure(200_000))
  await clock.settle()
  await teach($, queue, ledger)
  await clock.settle()
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  expect(await pane.find({ text: '· 5 turns' })).toBeDefined()
  // the last turn's own "(3 requests · …)" stays; only the session's total is left out
  expect((await texts(pane)).some(t => /turns? · \d+ requests?/.test(t))).toBe(false)
})

test('the pane puts the requests after the turns', async ($, on) => {
  const ledger = { usd: 0 }
  const queue: Usage[] = []
  const clock = world(on, [], [], [], [], {}, [], ledger)
  turns(on, queue)
  await $.session.measure(measure(200_000))
  await clock.settle()
  await teach($, queue, ledger)
  await clock.settle()
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  expect(await pane.find({ text: '· 3 turns · 6 requests' })).toBeDefined()
})

// the trend in the band, shaded like the pane's: Messages' core to glow, not one theme key
const SPARK_GLYPHS = /^[▁▂▃▄▅▆▇█]+$/
const sparkColours = async (ui: any) =>
  ((await ui.findAll({ type: 'Text' })) as { text: string; props: { color?: string } }[]).filter(t => SPARK_GLYPHS.test(t.text)).map(t => t.props.color)

test("the band's trend takes the palette's colours, as the pane's does", async ($, on) => {
  const clock = world(on, [])
  for (const t of [20_000, 26_000, 40_000, 52_000]) await $.session.measure(measure(t))
  await clock.settle()
  const colours = await sparkColours(await mountBand($))
  expect(colours.length).toBeGreaterThan(0)
  // the shaded past points are hex; the newest keeps the fill's theme key
  expect(colours.some(c => /^#[0-9a-f]{6}$/i.test(c ?? ''))).toBe(true)
  expect(colours[colours.length - 1]).toBe('success')
})

test("the band's trend in claude keeps the 0.7 colours", { options: { palette: 'claude' } }, async ($, on) => {
  const clock = world(on, [])
  for (const t of [20_000, 26_000, 40_000, 52_000]) await $.session.measure(measure(t))
  await clock.settle()
  const colours = await sparkColours(await mountBand($))
  expect(colours.some(c => /^#/.test(c ?? ''))).toBe(false)
})

test('animation off keeps the hot badge still', { options: { animation: 'off' } }, async ($, on) => {
  const clock = world(on, [])
  for (const t of [300_000, 400_000, 500_000, 800_000]) await $.session.measure(measure(t))
  await clock.settle()
  const band = await mountBand($)
  expect(await tides(band)).toEqual([])
  const badge = ((await band.findAll({ type: 'Text' })) as { text: string; props: { color?: string } }[]).find(t => t.text.startsWith('⚠'))
  expect(badge?.props.color).toBe('error')
})

// 0.8.0, the look in the pane
const mountPane = ($: Engine, cols = 48) => $.ui.mount({ plugin: 'ctx', surface: 'terminal', component: 'Pane', requestId: 'ctx', props: paneProps(cols) })
const EMBER = { tool: '#d97757', water: '#9fa8e0', amber: '#f6d36b', red: '#ff5c5c' }

test('the pane bar is exact, in palette colours, with water', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const bar = await barTide(await mountPane($))
  expect(bar?.width).toBe(48)
  const glyphs = bar?.props.cells.map((c: { ch: string }) => c.ch).join('') as string
  expect(glyphs).toHaveLength(48)
  expect(glyphs).toMatch(/^[█▏▎▍▌▋▊▉]+≈~+░+$/)
  expect(bar?.props.cells.some((c: { color: string }) => c.color === EMBER.tool)).toBe(true)
})

test('swatches match their category', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const swatches = ((await (await mountPane($)).findAll({ type: 'Text', text: '■' })) as any[]).map(t => t.props.color)
  expect(swatches).toContain(EMBER.tool)
})

test('the newest sparkline point pulses while a turn runs', async ($, on) => {
  const clock = world(on, [])
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', async () => ({ text: '' }))
  for (const t of [20_000, 26_000]) await $.session.measure(measure(t))
  await clock.settle()
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  const pane = await mountPane($)
  const pulse = async () => (await tides(pane)).filter(p => p.width === 1)
  expect(await pulse()).toHaveLength(1)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  expect(await pulse()).toHaveLength(0)
})

test('section gauges take their category colour', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const fills = ((await (await mountPane($)).findAll({ type: 'Text' })) as any[]).filter(t => /^█+[▏▎▍▌▋▊▉]?$|^[▏▎▍▌▋▊▉]$/.test(t.text)).map(t => t.props.color)
  // MCP tools in agent-pulse's agent colour, no longer all `claude`
  expect(fills).toContain('#8cc7b5')
  expect(fills).not.toContain('claude')
})

test('heat comes from the palette', async ($, on) => {
  const clock = world(on, [])
  for (const t of [300_000, 400_000, 500_000, 800_000]) await $.session.measure(measure(t))
  await clock.settle()
  const pane = await mountPane($)
  const warn = ((await pane.findAll({ type: 'Text' })) as any[]).find(t => t.text.startsWith('⚠ Auto-compact is close'))
  expect(warn.props.color).toBe(EMBER.red)
  const left = ((await pane.findAll({ type: 'Text' })) as any[]).find(t => t.text.includes('turns to auto-compact'))
  expect(left.props.color).toBe(EMBER.red)
})

test('claude palette: the pane keeps 0.7 colours', { options: { palette: 'claude' } }, async ($, on) => {
  const clock = world(on, [])
  for (const t of [300_000, 400_000, 500_000, 800_000]) await $.session.measure(measure(t))
  await clock.settle()
  const pane = await mountPane($)
  const warn = ((await pane.findAll({ type: 'Text' })) as any[]).find(t => t.text.startsWith('⚠ Auto-compact is close'))
  expect(warn.props.color).toBe('error')
  expect(((await pane.findAll({ type: 'Text', text: '■' })) as any[]).map(t => t.props.color)).toContain('permission')
  expect(await barText(pane)).toMatch(/·+/)
})

// 0.8.0, Desktop: an SVG pill in the band (0.8.1: and in the pane, at the pane's width)
const svgs = async (ui: any) => ((await ui.findAll({ type: 'Svg' })) as { props: { width?: number; source?: string } }[]).map(n => n.props)

test('the Desktop band draws an Svg and no Client', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const band = await $.ui.mount({ plugin: 'ctx', surface: 'desktop', component: 'AbovePrompt', props: bandProps(120) })
  const pill = (await svgs(band)).find(p => p.width === 128)
  expect(pill?.source).toContain('class="wave"')
  expect(await tides(band)).toEqual([])
  expect(await band.find({ text: '4%' })).toBeDefined()
})

test('the Desktop band in claude still draws hex colours', { options: { palette: 'claude' } }, async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const band = await $.ui.mount({ plugin: 'ctx', surface: 'desktop', component: 'AbovePrompt', props: bandProps(120) })
  const pill = (await svgs(band)).find(p => p.width === 128)
  expect(pill?.source).not.toMatch(/(fill|stop-color)="(permission|promptBorder|inactive)"/)
  expect(pill?.source).not.toContain('class="wave"')
})

// A Text bar of `width` cells overran Desktop's pane and wrapped (seen live, 0.8.0): block and
// wave glyphs fall back to fonts of their own widths. The pane's bar is an Svg of the pane's pixels.
test('the Desktop pane draws its bar as an Svg that fits the pane, and no Text bar', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'desktop', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  const bar = (await svgs(pane)).find(p => (p.width ?? 0) > 128)
  // 48 cells of 8 px less the margin
  expect(bar?.width).toBe(368)
  expect(bar?.source).toContain('class="wave"')
  expect(bar?.source).toContain('auto-compact 967k')
  expect(await tides(pane)).toEqual([])
  // the foam only the water's edge draws: no Text bar
  expect(await barText(pane)).not.toContain('≈')
})

test('the Desktop pane takes the narrower of the viewport and the body columns, and has a floor', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const wide = await $.ui.mount({ plugin: 'ctx', surface: 'desktop', component: 'Pane', requestId: 'ctx', props: paneProps(200) })
  // capped, so a very wide pane does not draw a bar the eye can't take in
  expect((await svgs(wide)).find(p => (p.width ?? 0) > 128)?.width).toBe(560)
  await wide.unmount()
  const tiny = await $.ui.mount({ plugin: 'ctx', surface: 'desktop', component: 'Pane', requestId: 'ctx', props: paneProps(10) })
  expect((await svgs(tiny)).find(p => (p.width ?? 0) > 100)?.width).toBe(120)
})

test('the Desktop pane plays a growth by redraws, then stops', async ($, on) => {
  const clock = world(on, [])
  await $.session.measure(measure(36_500))
  await clock.settle()
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'desktop', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  await $.session.measure(measure(60_000))
  await clock.advance(300)
  const colours = async () => ((await barRuns(pane)) as { props: { color?: string } }[]).map(t => t.props.color)
  // the ember sparkle is on the bar while the glow plays
  expect((await colours()).some(c => ['#ffe3b0', '#f6c177', '#f3a97c', '#e8957a'].includes(c ?? ''))).toBe(true)
  await clock.advance(2000)
  expect((await colours()).some(c => c === '#ffe3b0')).toBe(false)
})

test('the Desktop pane breathes its warning glyph', async ($, on) => {
  const clock = world(on, [])
  for (const t of [300_000, 400_000, 500_000, 800_000]) await $.session.measure(measure(t))
  await clock.settle()
  const pane = await $.ui.mount({ plugin: 'ctx', surface: 'desktop', component: 'Pane', requestId: 'ctx', props: paneProps(48) })
  expect((await svgs(pane)).filter(p => p.width === 10)).toHaveLength(1)
  expect(await pane.find({ text: 'Auto-compact is close · c compacts on your terms' })).toBeDefined()
})
