import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createWindowsToastTransport } from '../index.js'

test('Windows transport passes an ASCII payload to the hidden PowerShell helper', async () => {
  let call
  const fakeSpawn = (command, args, options) => {
    const child = new EventEmitter()
    call = { command, args, options, child }
    queueMicrotask(() => child.emit('exit', 0, null))
    return child
  }
  const transport = createWindowsToastTransport({ appId: 'electron.app.DeepSeek Harness', spawnImpl: fakeSpawn })
  const ok = await transport.show({ kind: 'completed', title: '任务已完成', body: '演示\n结果 <&> "引号"', duration: 'long' })
  assert.equal(ok, true)
  assert.match(call.command, /WindowsPowerShell\\v1\.0\\powershell\.exe$/u)
  assert.equal(call.options.windowsHide, true)
  assert.equal(call.options.stdio, 'ignore')
  assert.equal(call.args.includes('-EncodedCommand'), false)
  assert.equal(call.args[call.args.indexOf('-File') + 1].endsWith('toast.ps1'), true)
  const payload = JSON.parse(Buffer.from(call.args.at(-1), 'base64').toString('utf8'))
  assert.deepEqual(payload, {
    appId: 'electron.app.DeepSeek Harness',
    title: '任务已完成',
    body: '演示\n结果 <&> "引号"',
    duration: 'long',
  })
  assert.match(call.args.at(-1), /^[A-Za-z0-9+/]+=*$/u)
})

test('transport reports spawn errors and nonzero exits as false', async () => {
  const broken = createWindowsToastTransport({
    appId: 'x',
    spawnImpl: () => { throw new Error('no shell') },
  })
  assert.equal(await broken.show({ kind: 'x', title: 't', body: 'b' }), false)

  const failing = createWindowsToastTransport({
    appId: 'x',
    spawnImpl: () => {
      const child = new EventEmitter()
      queueMicrotask(() => child.emit('exit', 1, null))
      return child
    },
  })
  assert.equal(await failing.show({ kind: 'x', title: 't', body: 'b' }), false)
})

test('disposing the transport prevents late deliveries', async () => {
  const transport = createWindowsToastTransport({ appId: 'x', spawnImpl: () => new EventEmitter() })
  transport.dispose()
  assert.equal(await transport.show({ kind: 'x', title: 't', body: 'b' }), false)
})
