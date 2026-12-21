import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { apply } from '../index.js'
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/core.js'
import { FOREGROUND_HELPER, PopupBridge, WINUI_EXE } from '../lib/popup-bridge.js'
import { InteractiveCoordinator } from '../lib/interactive.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function runClientInVm({ pingOk, navResponses = [], openSession }) {
  const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const fetched = []
  const intervals = []
  const timeouts = []
  const openedSessions = []
  let registeredSlots = 0
  let loadedModule = null
  let navIndex = 0
  const disposers = []

  const events = new Map()
  const windowObj = {
    location: { protocol: 'dsh-app:', hostname: 'app' },
    __ModuleLoader__: {
      load(mod) { loadedModule = mod },
    },
    addEventListener(name, fn) { events.set(name, fn) },
    removeEventListener(name) { events.delete(name) },
    setInterval(fn, ms) { const id = intervals.length + 1; intervals.push({ id, fn, ms, cleared: false }); return id },
    clearInterval(id) { const item = intervals.find(x => x.id === id); if (item) item.cleared = true },
    setTimeout(fn, ms) { const id = timeouts.length + 1; timeouts.push({ id, fn, ms, cleared: false }); return id },
    clearTimeout(id) { const item = timeouts.find(x => x.id === id); if (item) item.cleared = true },
  }
  const documentObj = {
    hidden: false,
    hasFocus: () => true,
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
  }
  const fetchImpl = async (url) => {
    fetched.push(url)
    if (url === '/dsh-desktop-notify/ping') {
      return { ok: pingOk, status: pingOk ? 200 : 404, json: async () => ({ ok: pingOk }) }
    }
    if (url.startsWith('/dsh-desktop-notify/nav')) {
      const payload = navResponses[Math.min(navIndex++, Math.max(0, navResponses.length - 1))] ?? { epoch: 'e1', seq: 0, sessionId: null }
      return { ok: true, status: 200, json: async () => payload }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }

  const sandbox = {
    window: windowObj,
    document: documentObj,
    fetch: fetchImpl,
    AbortSignal,
    console,
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(code, sandbox)
  const plugin = loadedModule.factory(() => null)
  const ctx = {
    uiWorkspace: { openSession: openSession ?? (sid => openedSessions.push(sid)) },
    inject(_deps, cb) {
      cb({
        effect: fn => { const d = fn(); if (typeof d === 'function') disposers.push(d) },
        slots: {
          inject: (_name, fn) => fn(),
          register: () => { registeredSlots += 1; return () => {} },
        },
      })
    },
    effect(fn) {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
    },
  }
  plugin.apply(ctx)
  return {
    fetched,
    events,
    tick: async () => {
      const timer = timeouts.find(item => !item.cleared)
      assert.ok(timer)
      timer.cleared = true
      await timer.fn()
      await new Promise(resolve => setImmediate(resolve))
    },
    intervals,
    timeouts,
    openedSessions,
    getRegisteredSlots: () => registeredSlots,
    dispose: () => disposers.forEach(d => d()),
  }
}

test('disabled Host config registers zero listeners, zero routes, and zero timers (Linux/disabled safety)', () => {
  let listeners = 0
  let injects = 0
  let effects = 0
  const ctx = {
    agents: new Map(),
    on() { listeners += 1 },
    inject() { injects += 1 },
    effect() { effects += 1 },
  }
  apply(ctx, { enabled: false })
  assert.equal(listeners, 0)
  assert.equal(injects, 0)
  assert.equal(effects, 0)
})

test('client.js stops cleanly on 404 ping (Linux/macOS or disabled Host) with zero 404 polling storm', async () => {
  const env = runClientInVm({ pingOk: false })
  await sleep(30)
  assert.deepEqual(env.fetched, ['/dsh-desktop-notify/ping'])
  assert.equal(env.intervals.length, 0)
  assert.equal(env.timeouts.length, 0)
  assert.equal(env.getRegisteredSlots(), 0)
  env.dispose()
})

test('client.js starts navigation polling on 200 ping, opens exact session, and cleans up on dispose', async () => {
  const env = runClientInVm({
    pingOk: true,
    navResponses: [{ epoch: 'e1', seq: 1, sessionId: 'session-target-42' }],
  })
  await sleep(30)
  assert.equal(env.intervals.length, 1)
  await env.tick()
  await env.tick()
  assert.ok(env.fetched.includes('/dsh-desktop-notify/nav?seq=1&epoch=e1'))
  assert.deepEqual(env.openedSessions, ['session-target-42'])
  env.dispose()
  assert.equal(env.intervals.every(i => i.cleared), true)
  assert.equal(env.timeouts.every(i => i.cleared), true)
})

test('real dsh-window.exe survives 8 concurrent foreground queries with valid JSON', { skip: process.platform !== 'win32' || !existsSync(FOREGROUND_HELPER) }, async () => {
  const runOne = () => new Promise((resolve, reject) => {
    execFile(FOREGROUND_HELPER, ['foreground'], { windowsHide: true, timeout: 4000, encoding: 'utf8' }, (error, stdout) => {
      if (error) { reject(error); return }
      const parsed = JSON.parse(stdout.trim())
      resolve(parsed)
    })
  })
  const results = await Promise.all(Array.from({ length: 8 }, () => runOne()))
  assert.equal(results.length, 8)
  for (const res of results) {
    assert.equal(res.ok, true)
    assert.equal(typeof res.isDsh, 'boolean')
  }
})

test('real WinUI 3 DshNotifyCard.exe + PopupBridge + InteractiveCoordinator E2E auto-review approval round-trip', { skip: process.platform !== 'win32' || !existsSync(WINUI_EXE) }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-e2e-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cfg = normalizeConfig({ popupRenderer: 'winui3', popupTimeoutMs: 30000 })
  const bridge = new PopupBridge({
    config: cfg,
    spoolPath: join(dir, 'spool.jsonl'),
    foregroundQuery: async () => false,
    pollMs: 40,
  })
  t.after(() => bridge.dispose())

  const coordinator = new InteractiveCoordinator({
    config: cfg,
    helper: bridge,
    transport: { show: async () => true },
  })
  t.after(() => coordinator.dispose())

  let nextCalled = false
  const req = {
    agent: { id: 'session-e2e', session: { id: 'session-e2e', header: { cwd: 'C:\\Projects\\demo' }, snapshotEvents: () => [] } },
    toolName: 'pwsh',
    reason: 'Auto review denied tool "pwsh": destructive command needs user confirmation',
  }

  const decisionPromise = coordinator.tryApproval(req, async () => {
    nextCalled = true
    return 'rejected'
  }, { titleOf: () => 'E2E 自动审查测试' })

  // Wait until real DshNotifyCard.exe is spawned and receipt registered
  let receipt
  for (let i = 0; i < 40 && !receipt; i += 1) {
    receipt = [...bridge.receipts.values()][0]
    if (!receipt) await sleep(50)
  }
  assert.ok(receipt, 'real WinUI card receipt should exist')
  assert.equal(receipt.surface, 'winui3')

  // 1. Inject forged nonce & prototype pollution payloads — must be ignored!
  appendFileSync(receipt.path, JSON.stringify({
    schema: 2, type: 'popup-action', id: receipt.id, tag: receipt.tag, nonce: 'wrong-nonce', action: 'reject',
  }) + '\n')
  appendFileSync(receipt.path, JSON.stringify({
    schema: 2, type: 'popup-action', id: receipt.id, tag: receipt.tag, nonce: receipt.nonce, action: 'toString',
  }) + '\n')
  await sleep(120)
  assert.equal(bridge.receipts.has(receipt.id), true, 'forged or prototype actions must not settle the approval')

  // 2. Write legitimate signed allow action (exact wire format emitted by DshNotifyCard.exe)
  appendFileSync(receipt.path, JSON.stringify({
    schema: 2, type: 'popup-action', id: receipt.id, tag: receipt.tag, nonce: receipt.nonce, action: 'allow', input: null, surface: 'winui3',
  }) + '\n')

  const outcome = await decisionPromise
  assert.equal(outcome, 'allowed-once', 'auto-review approval must resolve allowed-once without falling back to DSH')
  assert.equal(nextCalled, false, 'next() must never be invoked after notification approval succeeds')
  assert.equal(existsSync(receipt.path), false, 'inbox file must be immediately unlinked')
})

test('real WinUI 3 burst of 5 simultaneous cards + immediate dispose leaves zero leaked receipts or inbox files', { skip: process.platform !== 'win32' || !existsSync(WINUI_EXE) }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-burst-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cfg = normalizeConfig({ popupRenderer: 'winui3', popupTimeoutMs: 15000 })
  const bridge = new PopupBridge({
    config: cfg,
    spoolPath: join(dir, 'spool.jsonl'),
    foregroundQuery: async () => false,
    pollMs: 80,
  })

  const ids = ['b1', 'b2', 'b3', 'b4', 'b5']
  const shown = await Promise.all(ids.map((id, i) => bridge.showInteractive({
    id,
    tag: `tag-${id}`,
    kind: 'completed',
    title: '任务已完成',
    sessionTitle: `并发压力测试 #${i + 1}`,
    detail: '验证多卡片堆叠与快速退出清理。',
    body: `并发压力测试 #${i + 1}\n验证多卡片堆叠与快速退出清理。`,
    actions: [],
  })))
  assert.deepEqual(shown, [true, true, true, true, true])
  assert.equal(bridge.receipts.size, 5)
  const paths = [...bridge.receipts.values()].map(r => r.path)
  await sleep(500)

  bridge.dispose()
  assert.equal(bridge.receipts.size, 0)
  assert.equal(bridge.activeSlots.size, 0)
  for (const p of paths) {
    assert.equal(existsSync(p), false, `inbox file ${p} must be cleaned up on dispose`)
  }
})

test('navigation retries rejected opens, ignores repeated delivery, and resets on host restart', async t => {
  const first = {epoch:'host-a',seq:7,sessionId:'seven'}
  const second = {epoch:'host-b',seq:1,sessionId:'one'}
  const opened = []
  const env = runClientInVm({pingOk:true, navResponses:[first,first,first,second,second],
    openSession: async id => {
      opened.push(id)
      if (opened.length === 1) throw new Error('not ready')
    }})
  t.after(env.dispose)
  await sleep(15)
  for(let i=0;i<5;i++) await env.tick()
  assert.deepEqual(opened, ['seven','seven','one'])
  const nav = env.fetched.filter(s=>s.includes('/nav?'))
  assert.match(nav[1], /seq=0&epoch=host-a$/)
  assert.match(nav[2], /seq=7&epoch=host-a$/)
  assert.match(nav[4], /seq=1&epoch=host-b$/)
})

test('navigation slows when idle and polls immediately on focus', async () => {
  const env = runClientInVm({pingOk:true})
  await sleep(15)
  for(let i=0;i<5;i++) await env.tick()
  assert.equal(env.timeouts.at(-1).ms, 1000)
  const before = env.fetched.length
  env.events.get('focus')()
  await new Promise(resolve=>setImmediate(resolve))
  assert.ok(env.fetched.slice(before).some(s=>s.includes('/nav?')))
  assert.equal(env.timeouts.at(-1).ms, 200)
  assert.equal(env.timeouts.filter(item=>!item.cleared).length, 1)
  env.dispose()
  assert.equal(env.events.size, 0)
  assert.ok(env.timeouts.every(item=>item.cleared))
})

test('muted requests reach host once without an interactive card, malformed prefs can load', {skip:process.platform!=='win32'}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dsh-muted-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const prefsFile=join(dir,'prefs.json')
  appendFileSync(prefsFile,'{bad')
  const hooks=new Map(), dispose=[]
  const ctx={agents:new Map(),inject(){},on(name,handler){hooks.set(name,handler)},effect(fn){dispose.push(fn())}}
  t.after(()=>dispose.forEach(fn=>fn()))
  const approval=t.mock.method(InteractiveCoordinator.prototype,'tryApproval',async()=>null)
  const question=t.mock.method(InteractiveCoordinator.prototype,'tryQuestion',async()=>null)
  apply(ctx,{prefsFile,interactiveBackend:'off',mutedSessions:['quiet']})
  const agent={id:'quiet'}
  let visits=0
  const next=()=>++visits
  assert.equal(await hooks.get('approval/request')({agent,toolName:'example'},next),1)
  assert.equal(await hooks.get('user-questions/request')({agent,questions:[]},next),2)
  assert.equal(approval.mock.callCount()+question.mock.callCount(),0)
})
