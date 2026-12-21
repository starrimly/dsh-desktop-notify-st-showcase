import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, utimesSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { normalizeConfig } from '../lib/core.js'
import { FOREGROUND_HELPER, POPUP_POWERSHELL, POPUP_SCRIPT, PopupBridge, WINUI_DIR, WINUI_EXE, resolvePopupSpoolPath } from '../lib/popup-bridge.js'

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.killed = false
  }
  kill() {
    this.killed = true
    queueMicrotask(() => this.emit('exit', 1, 'SIGTERM'))
    return true
  }
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-notify-popup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, spoolPath: join(dir, 'inbox', 'results.jsonl') }
}

function make(t, options = {}) {
  const files = scratch(t)
  const children = []
  const spawned = []
  const logs = []
  const spawnImpl = options.spawnImpl ?? ((command, args, opts) => {
    const child = new FakeChild()
    children.push(child)
    spawned.push({ command, args, opts, child })
    queueMicrotask(() => child.emit('spawn'))
    return child
  })
  const bridge = new PopupBridge({
    config: normalizeConfig({ popupTimeoutMs: 45000, popupRenderer: 'wpf', ...options.config }),
    log: message => logs.push(message),
    spoolPath: files.spoolPath,
    spawnImpl,
    pollMs: 100_000,
    foregroundQuery: options.foregroundQuery,
    ...options.bridgeOptions,
  })
  t.after(() => bridge.dispose())
  return { bridge, children, spawned, logs, ...files }
}

function decodeWire(spawned) {
  const args = spawned[0].args
  const index = args.indexOf('-PayloadBase64')
  assert.ok(index >= 0)
  return JSON.parse(Buffer.from(args[index + 1], 'base64').toString('utf8'))
}

const flush = async (rounds = 5) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setImmediate(resolve))
}

test('popup bridge packages are present and inbox defaults to the per-user LocalAppData directory', () => {
  assert.equal(existsSync(POPUP_SCRIPT), true)
  assert.equal(existsSync(POPUP_POWERSHELL), true)
  assert.equal(existsSync(FOREGROUND_HELPER), true)
  assert.equal(existsSync(WINUI_EXE), true)
  assert.equal(existsSync(join(WINUI_DIR, 'Microsoft.ui.xaml.dll')), true, 'self-contained WinUI 3 runtime is shipped')
  assert.equal(existsSync(join(WINUI_DIR, 'Microsoft.WindowsAppRuntime.dll')), true)
  assert.equal(resolvePopupSpoolPath({}, { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }), 'C:\\Users\\me\\AppData\\Local\\dsh-desktop-notify\\popup-results.jsonl')
  assert.equal(resolvePopupSpoolPath({ popupSpoolPath: 'D:\\custom\\inbox.jsonl' }, { LOCALAPPDATA: 'x' }), 'D:\\custom\\inbox.jsonl')
})

test('auto/default renderer launches the real WinUI 3 executable with its self-contained runtime', async t => {
  const { bridge, spawned, logs } = make(t, { config: { popupRenderer: 'auto' } })
  assert.equal(bridge.available(), true)
  const ok = await bridge.showInteractive({
    id: 'w1', tag: 'dsh-notify-w1', title: '需要你审批', body: '发布\n允许执行？',
    actions: [{ id: 'allow', label: '允许执行', style: 'success' }, { id: 'reject', label: '拒绝', style: 'destructive' }],
  })
  assert.equal(ok, true)
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].command, WINUI_EXE)
  assert.equal(spawned[0].opts.cwd, WINUI_DIR)
  assert.equal(spawned[0].opts.windowsHide, true)
  assert.deepEqual(spawned[0].opts.stdio, ['pipe', 'pipe', 'pipe'])
  assert.deepEqual(spawned[0].args.slice(0, 2), ['--payload-base64', spawned[0].args[1]])
  assert.equal(spawned[0].args[2], '--spool-path')
  assert.equal(spawned[0].args[3], bridge.receipts.get('w1').path)
  const wire = JSON.parse(Buffer.from(spawned[0].args[1], 'base64').toString('utf8'))
  assert.equal(wire.schema, 2)
  assert.equal(wire.id, 'w1')
  assert.equal(wire.tag, 'dsh-notify-w1')
  assert.equal(wire.kind, 'notice')
  assert.equal(wire.resultChannel, 'stdio')
  assert.match(wire.nonce, /^[0-9a-f]{32}$/u)
  assert.equal(wire.title, '需要你审批')
  assert.equal(wire.body, '发布\n允许执行？')
  assert.equal(wire.actions.length, 2)
  assert.equal(bridge.receipts.get('w1').surface, 'winui3')
  assert.deepEqual(logs, [])
})

test('auto renderer falls back to WPF only when the WinUI process cannot spawn', async t => {
  const { dir, spoolPath } = scratch(t)
  const fakeWinui = join(dir, 'DshNotifyCard.exe')
  writeFileSync(fakeWinui, 'fake')
  const calls = []
  const spawnImpl = (command, args, opts) => {
    const child = new FakeChild()
    calls.push({ command, args, opts, child })
    if (calls.length === 1) {
      queueMicrotask(() => child.emit('error', Object.assign(new Error('cannot start'), { code: 'ENOENT' })))
    } else {
      queueMicrotask(() => child.emit('spawn'))
    }
    return child
  }
  const logs = []
  const bridge = new PopupBridge({
    config: normalizeConfig({ popupRenderer: 'auto', popupSpoolPath: spoolPath, foregroundQuery: async () => false }),
    log: message => logs.push(message), spoolPath, spawnImpl, pollMs: 100_000,
    winuiExe: fakeWinui,
  })
  t.after(() => bridge.dispose())
  assert.equal(await bridge.showInteractive({ id: 'f1', tag: 'tag-f1', title: 't', body: 'b', actions: [] }), true)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].command, fakeWinui)
  assert.equal(calls[1].command, POPUP_POWERSHELL)
  assert.equal(bridge.receipts.get('f1').surface, 'wpf')
  assert.ok(logs.some(line => line.includes('trying WPF fallback')))
})

test('explicit winui3 renderer does not silently use WPF when its executable is missing', async t => {
  const { bridge, spawned } = make(t, { config: { popupRenderer: 'winui3' }, bridgeOptions: { winuiExe: 'D:\\missing\\DshNotifyCard.exe' } })
  assert.equal(bridge.available(), false)
  assert.equal(await bridge.showInteractive({ id: 'x', tag: 'tag-x', title: 't', body: 'b', actions: [] }), false)
  assert.equal(spawned.length, 0)
})

test('startup removes only stale plugin inbox files and preserves unrelated files', t => {
  const { dir, spoolPath } = scratch(t)
  const inboxDir = join(dir, 'inbox')
  mkdirSync(inboxDir, { recursive: true })
  const stale = join(inboxDir, `popup-${'a'.repeat(32)}.jsonl`)
  const unrelated = join(inboxDir, 'notes.txt')
  writeFileSync(stale, 'old reply')
  utimesSync(stale, 1, 1)
  writeFileSync(stale + '.ack', 'old confirmation')
  utimesSync(stale + '.ack', 1, 1)
  const fresh = join(inboxDir, `popup-${'b'.repeat(32)}.jsonl`)
  writeFileSync(fresh, 'other host')
  writeFileSync(unrelated, 'keep')
  const bridge = new PopupBridge({ config: normalizeConfig(), spoolPath, log: () => {} })
  t.after(() => bridge.dispose())
  assert.equal(existsSync(stale), false)
  assert.equal(existsSync(stale + '.ack'), false)
  assert.equal(existsSync(fresh), true)
  assert.equal(existsSync(unrelated), true)
})

test('WinUI approval receipts require a matching action, independent confirmation, and expire with their card', async t => {
  for (const action of ['allow', 'reject']) {
    const { bridge, spawned } = make(t, { config: { popupRenderer: 'winui3' } })
    let acknowledge
    bridge.onActivation((event, callback) => { acknowledge = callback })
    const payload = { id: 'review', kind: 'auto-review-approval', title: '审批', body: 'test', actions: [{ id: action, label: action }] }
    assert.equal(await bridge.showInteractive(payload), true)
    const { args, child } = spawned[0]
    const { schema, id, tag, nonce, ack } = JSON.parse(Buffer.from(args[1], 'base64').toString('utf8'))
    assert.equal(ack, true)
    const receipt = { schema, id, tag, nonce, type: 'popup-action' }
    const file = args[3]
    appendFileSync(file, JSON.stringify({ ...receipt, action: 'mute-session' }) + '\n')
    bridge.poll()
    assert.equal(bridge.receipts.size, 1, 'a non-offered action cannot strand the claim')
    appendFileSync(file, JSON.stringify({ ...receipt, action }) + '\n')
    bridge.poll()
    const ackFile = file + '.ack'
    assert.equal(existsSync(ackFile), false)
    assert.equal(existsSync(file), false)
    acknowledge('not-verified')
    assert.equal(existsSync(ackFile), false)
    acknowledge('accepted')
    acknowledge('stale')
    assert.deepEqual(JSON.parse(readFileSync(ackFile, 'utf8')), { nonce, action, status: 'accepted' })
    if (action === 'allow') child.emit('exit', 0, null)
    else bridge.dispose()
    assert.equal(existsSync(ackFile), false)
    acknowledge('accepted')
    assert.equal(existsSync(ackFile), false)
  }
})

test('a popup process error after spawn hands off once even without an exit event', async t => {
  const { bridge, spawned } = make(t)
  const events = []
  bridge.onActivation(event => events.push(event))
  await bridge.showInteractive({ id: 'error-after-spawn', kind: 'approval', title: 't', body: 'b' })
  spawned[0].child.emit('error', new Error('unexpected helper failure'))
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(bridge.receipts.size, 0)
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'dismiss')
  assert.equal(events[0].synthetic, true)
})

function withPipes(t, { stdin = new PassThrough(), spoolPath } = {}) {
  const child = new FakeChild()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = stdin
  const result = make(t, {
    config: { popupRenderer: 'winui3' },
    bridgeOptions: spoolPath ? { spoolPath } : {},
    spawnImpl() {
      queueMicrotask(() => child.emit('spawn'))
      return child
    },
  })
  const { bridge } = result
  const events = []
  const confirmations = []
  bridge.onActivation((event, ack) => { events.push(event); confirmations.push(ack) })
  const show = async () => {
    assert(await bridge.showInteractive({
      id: 'approve', kind: 'auto-review-approval', title: '审批', body: 'test',
      actions: [{ id: 'allow', label: '允许' }, { id: 'reject', label: '拒绝' }],
    }))
    const { id, nonce, tag, path } = bridge.receipts.get('approve')
    const event = { type: 'popup-action', schema: 2, id, nonce, tag, action: 'allow', surface: 'winui3' }
    return { path, event, line: JSON.stringify(event) + '\n' }
  }
  return { ...result, child, show, events, confirmations }
}

test('a private WinUI pipe handles fragmented decisions once and ignores a late duplicate file', async t => {
  const { child, show, events, confirmations, bridge, logs } = withPipes(t)
  const { event, line, path } = await show()
  child.stderr.write('sensitive content not logged\nDSH_NOTIFY_ERROR:ExampleException\n')
  assert(logs.some(s => s.includes('ExampleException')))
  assert(!logs.some(s => s.includes('sensitive')))
  child.stdout.write('x'.repeat(66000) + line)
  child.stdout.write(JSON.stringify({ ...event, nonce: 'unknown' }) + '\n')
  child.stdout.write(line.slice(0, 10))
  assert.equal(events.length, 0)
  child.stdout.write(line.slice(10) + line)
  assert.deepEqual(events, [event])
  assert(!existsSync(path))
  confirmations[0]('accepted')
  assert.deepEqual(JSON.parse(child.stdin.read().toString()), { nonce: event.nonce, status: 'accepted', action: 'allow' })
  assert(!existsSync(path + '.ack'))
  writeFileSync(path, line)
  bridge.poll()
  child.emit('exit', 0, null)
  assert.equal(events.length, 1)
  assert(!existsSync(path))
  assert.equal(bridge.acknowledgements.size, 0)
})

test('approvals work over pipes with a blocked inbox and a broken acknowledgement pipe is contained', async t => {
  const { dir } = scratch(t)
  const blocked = join(dir, 'not-a-directory')
  writeFileSync(blocked, 'preserved')
  const stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback(Object.assign(new Error('closed'), { code: 'EPIPE' }))
    },
  })
  const { child, show, events, confirmations, logs, bridge } = withPipes(t, { stdin, spoolPath: join(blocked, 'spool') })
  assert(bridge.initError)
  const { event, line } = await show()
  child.stdout.write(line)
  confirmations[0]('accepted')
  await flush()
  assert.deepEqual(events, [event])
  assert(logs.some(s => s.includes('EPIPE')))
  assert.equal(readFileSync(blocked, 'utf8'), 'preserved')
  child.emit('exit', 0, null)
  assert.equal(bridge.acknowledgements.size, 0)
})

test('a blocked ACK file is never overwritten and the approval cannot be submitted twice', async t => {
  const { child, show, events, confirmations, bridge } = withPipes(t)
  const { path, line, event } = await show()
  writeFileSync(path, line)
  writeFileSync(path + '.ack', 'occupied')
  bridge.poll()
  confirmations[0]('accepted')
  child.stdout.write(line)
  child.emit('exit', 0, null)
  assert.deepEqual(events, [event])
  assert.equal(readFileSync(path + '.ack', 'utf8'), 'occupied')
})

test('a result arriving over stdout after the process exit event beats the dismiss fallback', async t => {
  const { child, show, events, bridge } = withPipes(t)
  const { line, event } = await show()
  child.emit('exit', 0, null)
  child.stdout.end(line)
  assert.deepEqual(events, [event])
  assert.equal(bridge.receipts.size, 0)
})

test('the host returns a hung approval to DSH once, and only after the extra grace period', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { child, show, events, bridge } = withPipes(t)
  const { line } = await show()
  t.mock.timers.tick(45000)
  assert.equal(events.length, 0)
  t.mock.timers.tick(30001)
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'dismiss')
  assert.equal(events[0].synthetic, true)
  assert(child.killed)
  child.stdout.write(line)
  assert.equal(events.length, 1)
  assert.equal(bridge.receipts.size, 0)
})

test('showInteractive starts one hidden STA PowerShell popup with a random correlation nonce', async t => {
  const { bridge, spawned, spoolPath } = make(t)
  assert.equal(bridge.available(), true)
  const ok = await bridge.showInteractive({
    id: 'abc', tag: 'dsh-notify-abc', title: '需要你回复', body: '配置\n用哪个端口？',
    actions: [], input: { placeholder: '输入回复…', button: '发送' },
  })
  assert.equal(ok, true)
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].command, POPUP_POWERSHELL)
  assert.equal(spawned[0].opts.windowsHide, true)
  assert.equal(spawned[0].opts.stdio, 'ignore')
  for (const flag of ['-STA', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden']) assert.ok(spawned[0].args.includes(flag), flag)
  assert.equal(spawned[0].args.includes('-File'), true)
  assert.equal(existsSync(spoolPath), false, 'no shared plaintext inbox file is created')
  const wire = decodeWire(spawned)
  assert.equal(wire.schema, 2)
  assert.equal(wire.id, 'abc')
  assert.equal(wire.tag, 'dsh-notify-abc')
  assert.match(wire.nonce, /^[0-9a-f]{32}$/u)
  assert.equal(wire.title, '需要你回复')
  assert.equal(wire.body, '配置\n用哪个端口？')
  assert.deepEqual(wire.input, { placeholder: '输入回复…', button: '发送' })
  assert.equal(wire.timeoutMs, 45000)
  assert.equal(bridge.receipts.get('abc').nonce, wire.nonce)
  const receipt = bridge.receipts.get('abc')
  assert.match(receipt.path, /popup-[0-9a-f]{32}\.jsonl$/u)
  assert.equal(spawned[0].args[spawned[0].args.indexOf('-SpoolPath') + 1], receipt.path)
  assert.equal(spawned[0].child.killed, false)
})

test('a real-shaped popup submit result is delivered once from its private inbox and immediately unlinked', async t => {
  const { bridge, spawned } = make(t)
  const events = []
  bridge.onActivation(event => events.push(event))
  await bridge.showInteractive({ id: 'abc', tag: 'dsh-notify-abc', title: '需要你回复', body: '问题', actions: [], input: { placeholder: 'x', button: '发送' } })
  const { nonce, tag } = decodeWire(spawned)
  const inbox = bridge.receipts.get('abc').path
  const line = JSON.stringify({ schema: 2, type: 'popup-action', id: 'abc', tag, nonce, action: 'submit', input: '  用 8080 端口 & <ok>  ' })
  appendFileSync(inbox, line.slice(0, 30))
  bridge.poll()
  assert.equal(events.length, 0, 'partial line waits for newline')
  assert.equal(existsSync(inbox), true)
  appendFileSync(inbox, line.slice(30) + '\n')
  bridge.poll()
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'submit')
  assert.equal(events[0].input, '  用 8080 端口 & <ok>  ')
  assert.equal(existsSync(inbox), false, 'the per-request inbox containing free text is removed after consumption')
  assert.equal(bridge.receipts.has('abc'), false)
  appendFileSync(inbox, line + '\n')
  bridge.poll()
  assert.equal(events.length, 1, 'replayed line is uncorrelated')
  await flush()
  assert.equal(spawned[0].child.exitCode, undefined)
})

test('forged or mismatched popup lines cannot resolve or consume another notification', async t => {
  const { bridge, spawned } = make(t)
  const events = []
  bridge.onActivation(event => events.push(event))
  await bridge.showInteractive({ id: 'approval-1', tag: 'dsh-notify-approval-1', title: '需要你审批', body: 'x', actions: [{ id: 'allow', label: '允许', style: 'success' }] })
  const { nonce, tag } = decodeWire(spawned)
  const inbox = bridge.receipts.get('approval-1').path
  const base = { schema: 2, type: 'popup-action', id: 'approval-1', tag, nonce, action: 'allow' }
  const bad = [
    { ...base, nonce: 'wrong' }, { ...base, nonce: undefined }, { ...base, tag: 'other' },
    { ...base, id: 'other' }, { ...base, schema: 1 }, { ...base, type: 'other' },
    { ...base, action: '' }, { ...base, action: 7 }, { ...base, action: 'toString' }, { ...base, action: 'approve' },
    { ...base, nonce: 'é'.repeat(nonce.length) },
  ]
  appendFileSync(inbox, bad.map(value => JSON.stringify(value)).join('\n') + '\nnot json\n')
  bridge.poll()
  assert.equal(events.length, 0)
  assert.equal(bridge.receipts.has('approval-1'), true)
  appendFileSync(inbox, JSON.stringify(base) + '\n')
  bridge.poll()
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'allow')
  assert.equal(existsSync(inbox), false)
})

test('blank or oversized free-text results are rejected without consuming the receipt', async t => {
  const { bridge, spawned } = make(t)
  const events = []
  bridge.onActivation(event => events.push(event))
  await bridge.showInteractive({ id: 'ask', tag: 'tag-ask', title: '需要你回复', body: '问题', actions: [], input: { placeholder: 'x', button: '发送' } })
  const { nonce, tag } = decodeWire(spawned)
  const inbox = bridge.receipts.get('ask').path
  const base = { schema: 2, type: 'popup-action', id: 'ask', tag, nonce, action: 'submit' }
  appendFileSync(inbox, [
    { ...base, input: '   \t  ' }, { ...base, input: '' }, { ...base, input: null },
    { ...base, input: 'x'.repeat(4001) }, { ...base, input: 'a\u0000b' },
  ].map(value => JSON.stringify(value)).join('\n') + '\n')
  bridge.poll()
  assert.deepEqual(events, [])
  assert.equal(bridge.receipts.has('ask'), true)
  assert.equal(existsSync(inbox), true)
  appendFileSync(inbox, JSON.stringify({ ...base, input: '有效回复' }) + '\n')
  bridge.poll()
  assert.equal(events.length, 1)
  assert.equal(events[0].input, '有效回复')
  assert.equal(existsSync(inbox), false)
})

test('closing or losing the popup without an answer returns a synthetic dismiss, never a verdict', async t => {
  const { bridge, spawned } = make(t)
  const events = []
  bridge.onActivation(event => events.push(event))
  await bridge.showInteractive({ id: 'a1', tag: 'tag-a1', title: '需要你审批', body: 'x', actions: [] })
  spawned[0].child.emit('exit', 0, null)
  await new Promise(resolve => setTimeout(resolve, 90))
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'dismiss')
  assert.equal(events[0].synthetic, true)
  assert.equal(events[0].id, 'a1')
  assert.equal(bridge.receipts.size, 0)
})

test('a result flushed within the post-exit grace window still wins over synthetic dismiss', async t => {
  const { bridge, spawned } = make(t)
  const events = []
  bridge.onActivation(event => events.push(event))
  await bridge.showInteractive({ id: 'a1b', tag: 'tag-a1b', title: '自动审查需要你确认', body: 'x', actions: [{ id: 'allow', label: '允许执行', style: 'success' }] })
  const { nonce, tag } = decodeWire(spawned)
  const inbox = bridge.receipts.get('a1b').path
  spawned[0].child.emit('exit', 0, null)
  setTimeout(() => {
    appendFileSync(inbox, JSON.stringify({ schema: 2, type: 'popup-action', id: 'a1b', tag, nonce, action: 'allow' }) + '\n')
  }, 15)
  await new Promise(resolve => setTimeout(resolve, 90))
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'allow')
  assert.equal(events[0].synthetic, undefined)
})

test('a result written right before process exit wins over the exit fallback', async t => {
  const { bridge, spawned } = make(t)
  const events = []
  bridge.onActivation(event => events.push(event))
  await bridge.showInteractive({ id: 'a2', tag: 'tag-a2', title: '需要你授权', body: 'x', actions: [{ id: 'allow', label: '允许本次', style: 'success' }] })
  const { nonce, tag } = decodeWire(spawned)
  appendFileSync(bridge.receipts.get('a2').path, JSON.stringify({ schema: 2, type: 'popup-action', id: 'a2', tag, nonce, action: 'allow' }) + '\n')
  spawned[0].child.emit('exit', 0, null)
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'allow')
  assert.equal(events[0].synthetic, undefined)
})

test('dismissInteractive and dispose kill the owned popup and prevent late actions', async t => {
  const first = make(t)
  const e1 = []
  first.bridge.onActivation(event => e1.push(event))
  await first.bridge.showInteractive({ id: 'one', tag: 'tag-one', title: 't', body: 'b', actions: [] })
  const firstInbox = first.bridge.receipts.get('one').path
  appendFileSync(firstInbox, 'stale')
  await first.bridge.dismissInteractive('tag-one')
  await flush()
  assert.equal(first.spawned[0].child.killed, true)
  assert.deepEqual(e1, [])
  assert.equal(first.bridge.receipts.size, 0)
  assert.equal(existsSync(firstInbox), false)

  const second = make(t)
  await second.bridge.showInteractive({ id: 'two', tag: 'tag-two', title: 't', body: 'b', actions: [] })
  second.bridge.dispose()
  assert.equal(second.spawned[0].child.killed, true)
  assert.equal(second.bridge.receipts.size, 0)
  assert.equal(await second.bridge.showInteractive({ id: 'three', tag: 'tag-three', title: 't', body: 'b', actions: [] }), false)
})

test('abort before process spawn confirmation kills the late child and resolves false', async t => {
  let child
  const spawnImpl = () => {
    child = new FakeChild()
    return child
  }
  const { bridge } = make(t, { spawnImpl })
  const pending = bridge.showInteractive({ id: 'slow', tag: 'tag-slow', title: 't', body: 'b', actions: [] })
  // showInteractive registered its listeners; the spawn event has not fired yet.
  await bridge.dismissInteractive('tag-slow')
  assert.equal(bridge.receipts.size, 0)
  child.emit('spawn')
  assert.equal(await pending, false)
  assert.equal(child.killed, true)
})

test('spawn errors and missing PowerShell/script make show fail safely', async t => {
  const failing = make(t, { spawnImpl: (_command, _args, _opts) => { throw new Error('spawn denied') } })
  assert.equal(await failing.bridge.showInteractive({ id: 'x', tag: 'tag-x', title: 't', body: 'b', actions: [] }), false)
  assert.equal(failing.bridge.receipts.size, 0)
  const missing = make(t, { bridgeOptions: { popupScript: 'D:\\does-not-exist\\popup.ps1' } })
  assert.equal(missing.bridge.available(), false)
  assert.equal(await missing.bridge.showInteractive({ id: 'x', tag: 'tag-x', title: 't', body: 'b', actions: [] }), false)
})

test('foreground and focus helpers parse the window tool JSON; errors are conservative', async t => {
  let mode = 'ok'
  const calls = []
  const execFileImpl = (file, args, options, callback) => {
    calls.push({ file, args, options })
    if (mode === 'error') { process.nextTick(() => callback(new Error('no window tool'), '', '')); return }
    process.nextTick(() => callback(null, args[0] === 'foreground' ? '{"ok":true,"isDsh":true,"foreground":{"process":"DeepSeek Harness"}}\n' : '{"ok":true,"focused":true}\n', ''))
  }
  const { bridge } = make(t, { bridgeOptions: { execFileImpl } })
  assert.equal(await bridge.isDshForeground(), true)
  assert.deepEqual(calls[0].args, ['foreground'])
  assert.equal(await bridge.focusDsh(), true)
  assert.deepEqual(calls[1].args, ['focus'])
  mode = 'error'
  assert.equal(await bridge.isDshForeground(), true, 'unknown focus is conservative')
  assert.equal(await bridge.focusDsh(), false)
  const custom = make(t, { foregroundQuery: async () => true }).bridge
  assert.equal(await custom.isDshForeground(), true)
  const missing = new PopupBridge({ config: normalizeConfig(), log: () => {}, popupScript: POPUP_SCRIPT, spoolPath: join(scratch(t).dir, 'empty.jsonl'), foregroundHelperPath: 'D:\\missing\\window.exe' })
  t.after(() => missing.dispose())
  assert.equal(await missing.isDshForeground(), true)
})

test('a transient read error recovers without disabling helper commands', async t => {
  const { bridge, spawned, logs } = make(t)
  const events = []
  bridge.onActivation(event => events.push(event))
  await bridge.showInteractive({ id: 'r', tag: 'tag-r', title: 't', body: 'b', actions: [] })
  const { nonce, tag } = decodeWire(spawned)
  const inbox = bridge.receipts.get('r').path
  mkdirSync(inbox)
  bridge.poll()
  assert.ok(logs.some(line => line.includes('popup inbox read failed')))
  assert.equal(bridge.available(), true)
  rmSync(inbox, { recursive: true, force: true })
  writeFileSync(inbox, JSON.stringify({ schema: 2, type: 'popup-action', id: 'r', tag, nonce, action: 'dismiss' }) + '\n')
  bridge.poll()
  assert.equal(events.length, 1)
  assert.ok(logs.some(line => line.includes('popup inbox read recovered')))
})

test('polling requires both a receipt and a listener, and stops after the last card', async t => {
  const {bridge} = make(t)
  const unsubscribe = bridge.onActivation(()=>{})
  assert.equal(bridge.timer,undefined)
  await bridge.showInteractive({id:'poll-a',tag:'tag-a',title:'a',body:'a',actions:[]})
  await bridge.showInteractive({id:'poll-b',tag:'tag-b',title:'b',body:'b',actions:[]})
  assert.ok(bridge.timer)
  await bridge.dismissInteractive('tag-a')
  assert.ok(bridge.timer)
  unsubscribe()
  assert.equal(bridge.timer,undefined)
  bridge.onActivation(()=>{})
  assert.ok(bridge.timer)
  await bridge.dismissInteractive('tag-b')
  assert.equal(bridge.timer,undefined)
})
