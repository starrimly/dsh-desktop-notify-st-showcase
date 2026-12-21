/**
 * DSH Desktop renderer companion.
 *
 * 1. Polls the authenticated same-origin navigation mailbox and invokes
 *    ctx.uiWorkspace.openSession(sessionId) on notification click.
 * 2. Reports real-time window focus/visibility state to the Host plugin so
 *    DSH stays distraction-free when in the foreground.
 * 3. Registers a single Settings section ("桌面提醒") for managing inputs,
 *    display compactness, muted sessions, and auto-approval rules.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-desktop-notify-st',
  factory(require) {
    const React = typeof require === 'function' ? require('react') : null
    const h = React ? React.createElement : null
    const LOG = '[dsh-desktop-notify-st]'

    function createStore() {
      let snapshot = null
      let loading = false
      let saving = false
      let message = ''
      const listeners = new Set()
      const notify = () => {
        for (const fn of [...listeners]) {
          try { fn() } catch (e) { console.error(LOG, 'listener error', e) }
        }
      }
      const getState = () => ({ snapshot, loading, saving, message })
      const subscribe = (fn) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
      const load = async () => {
        if (loading) return
        loading = true
        notify()
        try {
          const res = await fetch('/dsh-desktop-notify/prefs', { credentials: 'same-origin', cache: 'no-store' })
          if (res.ok) snapshot = await res.json()
        } catch (e) {
          console.warn(LOG, 'prefs load failed', e)
        } finally {
          loading = false
          notify()
        }
      }
      const post = async (body, hint = '') => {
        saving = true
        message = ''
        notify()
        try {
          const res = await fetch('/dsh-desktop-notify/prefs', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
          const data = await res.json().catch(() => null)
          if (res.ok && data?.snapshot) {
            snapshot = data.snapshot
            message = data.ok === false ? '操作未完成' : snapshot.saveFailed ? '' : hint
          } else {
            message = data?.error || '保存失败'
          }
        } catch (e) {
          message = e?.message || '请求失败'
        } finally {
          saving = false
          notify()
        }
      }
      return { getState, subscribe, load, post }
    }

    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

    /** Find the native Settings dialog nav button for this plugin. */
    function findNotifySettingsSection() {
      const dialog = document.querySelector('[role="dialog"][aria-modal="true"]')
      if (!dialog) return null
      for (const button of dialog.querySelectorAll('button')) {
        if (button.textContent?.trim() === '桌面提醒' || button.textContent?.trim() === 'Desktop notifications') return button
      }
      return null
    }

    /**
     * Open DSH's native Settings modal and select the desktop-notify section.
     * The shell exposes no cross-plugin "open section" service, so use its real
     * localized trigger button and then the registered nav row.
     */
    async function openNativeSettingsPanel() {
      let section = findNotifySettingsSection()
      if (!section) {
        const selectors = [
          '[data-testid="settings-trigger"]',
          '[data-settings-trigger]',
          'button[aria-label*="设置"]',
          'button[aria-label*="Settings"]',
          'button[title*="设置"]',
          'button[title*="Settings"]',
        ]
        let trigger = null
        for (const sel of selectors) {
          const el = document.querySelector(sel)
          if (el && typeof el.click === 'function') { trigger = el; break }
        }
        if (!trigger) {
          console.warn(LOG, 'native Settings trigger not found')
          return false
        }
        if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click()
        for (let attempt = 0; attempt < 16 && !section; attempt += 1) {
          await wait(50)
          section = findNotifySettingsSection()
        }
      }
      if (!section) {
        console.warn(LOG, 'desktop-notify Settings section not found')
        return false
      }
      section.scrollIntoView?.({ block: 'nearest' })
      section.click()
      return true
    }

    function buildSettingsComponent(store) {
      const { useEffect, useState } = React
      const cardStyle = {
        borderRadius: '12px',
        border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.22))',
        background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.04))',
        padding: '16px 18px',
        marginBottom: '14px',
      }
      const rowStyle = {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        padding: '8px 0',
      }
      const titleStyle = {
        fontSize: '13.5px',
        fontWeight: 500,
        color: 'var(--dsw-alias-label-primary, inherit)',
      }
      const descStyle = {
        fontSize: '12px',
        lineHeight: '17px',
        color: 'var(--dsw-alias-label-secondary, #6b7280)',
        marginTop: '2px',
      }
      const sectionHeadingStyle = {
        fontSize: '14px',
        fontWeight: 600,
        marginBottom: '8px',
        color: 'var(--dsw-alias-label-primary, inherit)',
      }
      const btnStyle = (primary = false) => ({
        padding: '6px 12px',
        borderRadius: '6px',
        border: primary ? '1px solid var(--dsw-alias-brand-primary, #3b62f6)' : '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28))',
        background: primary ? 'var(--dsw-alias-brand-primary, #3b62f6)' : 'var(--dsw-alias-bg-layer-2, transparent)',
        color: primary ? '#ffffff' : 'var(--dsw-alias-label-primary, inherit)',
        fontSize: '12.5px',
        fontWeight: primary ? 600 : 500,
        cursor: 'pointer',
      })
      const inputStyle = {
        height: '32px',
        padding: '0 10px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28))',
        background: 'var(--dsw-alias-bg-base, transparent)',
        color: 'var(--dsw-alias-label-primary, inherit)',
        fontSize: '13px',
      }
      const chipStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '4px 10px',
        borderRadius: '999px',
        border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.25))',
        background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08))',
        fontSize: '12px',
      }

      const ToggleRow = ({ label, desc, checked, onChange, disabled }) => h(
        'div',
        { style: rowStyle },
        h('div', { style: { flex: 1 } }, h('div', { style: titleStyle }, label), desc ? h('div', { style: descStyle }, desc) : null),
        h('input', {
          type: 'checkbox',
          checked: Boolean(checked),
          disabled: Boolean(disabled),
          onChange: (e) => onChange(e.target.checked),
          style: { width: '16px', height: '16px', accentColor: 'var(--dsw-alias-brand-primary, #3b62f6)', cursor: 'pointer' },
        }),
      )

      /**
       * Commit numeric settings on blur/Enter, not on every keystroke. A
       * controlled value that immediately normalizes and re-renders makes
       * multi-digit edits such as 15 seconds impossible to type.
       */
      const NumberField = ({ value, min, max, title, onCommit, disabled }) => {
        const [draft, setDraft] = useState(String(value))
        useEffect(() => { setDraft(String(value)) }, [value])
        const commit = () => {
          const parsed = Number(draft)
          if (draft.trim() === '' || !Number.isFinite(parsed)) {
            setDraft(String(value))
            return
          }
          const next = Math.min(max, Math.max(min, Math.round(parsed)))
          setDraft(String(next))
          if (next !== value) onCommit(next)
        }
        return h('input', {
          type: 'number',
          min,
          max,
          value: draft,
          disabled: Boolean(disabled),
          'aria-label': title,
          style: { ...inputStyle, width: '76px' },
          onChange: (e) => setDraft(e.target.value),
          onBlur: commit,
          onKeyDown: (e) => {
            if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
            if (e.key === 'Escape') { setDraft(String(value)); e.preventDefault(); e.currentTarget.blur() }
          },
        })
      }

      return function DesktopNotifySettings() {
        const [state, setState] = useState(() => store.getState())
        const [toolInput, setToolInput] = useState('')
        const [preview, setPreview] = useState({ busy: false, message: '' })
        const tryCard = async kind => {
          setPreview({ busy: true, message: '等待测试卡片回执…' })
          const control = new AbortController()
          const timer = setTimeout(() => control.abort(), 30000)
          try {
            const res = await fetch('/dsh-desktop-notify/prefs', {
              method: 'POST', credentials: 'same-origin', cache: 'no-store',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'previewInteraction', kind }), signal: control.signal,
            })
            const data = await res.json()
            setPreview({ busy: false, message: data.message || data.error || '请重新启动 DSH 后测试' })
          } catch {
            setPreview({ busy: false, message: '测试未收到回执，请检查 DSH 是否仍在运行' })
          } finally { clearTimeout(timer) }
        }

        useEffect(() => {
          const unsub = store.subscribe(() => setState({ ...store.getState() }))
          void store.load()
          return unsub
        }, [])

        const snap = state.snapshot
        const cfg = snap?.config
        if (!cfg) {
          return h('div', { style: { padding: '12px 0', fontSize: '13px', color: 'var(--dsw-alias-label-secondary, #6b7280)' } },
            state.loading ? '正在加载桌面提醒设置…' : '桌面提醒设置仅在 Windows 桌面版 Host 运行时可用。')
        }

        const patch = (p, hint = '已保存') => void store.post({ patch: p }, hint)
        const sessionEntries = Object.entries(snap.sessionAutoApprove || {})
        const muted = snap.mutedSessions || []

        return h(
          'div',
          { style: { maxWidth: '680px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px', gap: '12px' } },
            h('div', null,
              h('div', { style: { fontSize: '16px', fontWeight: 600 } }, '桌面提醒与自动审批'),
              h('div', { style: descStyle }, '点击通知正文打开对应会话。在卡片上处理审批或直接回复。'),
            ),
          ),
          h('div', { style: cardStyle },
            h('div', { style: sectionHeadingStyle }, '测试本机通知'),
            h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
              h('button', {
                type: 'button', disabled: state.saving || !cfg.enabled, style: btnStyle(),
                onClick: () => void store.post({ action: 'testNotification' }, '已发出完成提醒'),
              }, '完成提醒'),
              ...[['approval', '审批按钮'], ['question', '提问与回复']].map(([kind, label]) =>
                h('button', { key: kind, type: 'button', disabled: preview.busy || !cfg.enabled,
                  style: btnStyle(), onClick: () => void tryCard(kind) }, label)),
            ),
            h('div', { role: 'status', style: descStyle }, !cfg.enabled ? '启用桌面提醒后可以测试。'
              : preview.message || '按钮结果会显示在这里。测试不执行任务、不修改权限，也不发送消息。'),
          ),
          snap.saveFailed ? h('div', { role: 'alert', style: { marginBottom: '10px' } },
            '设置未写入磁盘，仅本次运行生效。请检查文件权限，重启后核对自动允许规则。') : null,
          state.message ? h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-brand-primary, #3b62f6)', marginBottom: '10px' } }, state.message) : null,

          // 1. 提醒时机与焦点行为
          h('div', { style: cardStyle },
            h('div', { style: sectionHeadingStyle }, '提醒时机与窗口行为'),
            h(ToggleRow, {
              label: '启用桌面提醒',
              desc: '关闭后停止桌面提醒，已设置的自动允许规则仍然有效。',
              checked: cfg.enabled,
              disabled: state.saving,
              onChange: (v) => patch({ enabled: v }),
            }),
            h(ToggleRow, {
              label: '仅在 DSH 不在前台时提醒（推荐）',
              desc: '你在 DSH 窗口内工作时不弹右下角卡片，避免遮挡与打扰；切回 DSH 时自动清理闲置通知。',
              checked: cfg.onlyWhenUnfocused,
              disabled: state.saving,
              onChange: (v) => patch({ onlyWhenUnfocused: v }),
            }),
            h(ToggleRow, {
              label: '在卡片点击允许/拒绝/发送后自动切回 DSH',
              desc: '默认关闭，让你留在当前应用继续操作；点击卡片正文或「…」打开对话始终会切回 DSH。',
              checked: cfg.focusOnAction,
              disabled: state.saving,
              onChange: (v) => patch({ focusOnAction: v }),
            }),
          ),

          // 2. 提醒场景
          h('div', { style: cardStyle },
            h('div', { style: sectionHeadingStyle }, '提醒场景'),
            h(ToggleRow, { label: '任务完成（纯通知）', desc: '仅展示标题与精简摘要，点击卡片直达对话。', checked: cfg.completion, disabled: state.saving, onChange: (v) => patch({ completion: v }) }),
            h(ToggleRow, { label: '任务出错 / 断线重连 / 中断', desc: '按故障类型提供重连继续或让 DSH 重试按钮。', checked: cfg.errors, disabled: state.saving, onChange: (v) => patch({ errors: v }) }),
            h(ToggleRow, { label: '工具审批与授权卡片', checked: cfg.approvals, disabled: state.saving, onChange: (v) => patch({ approvals: v }) }),
            h(ToggleRow, { label: '自动审查拦截 / 失败提醒', checked: cfg.autoReview, disabled: state.saving, onChange: (v) => patch({ autoReview: v }) }),
            h(ToggleRow, { label: '单选与自由文本提问卡片', checked: cfg.questions, disabled: state.saving, onChange: (v) => patch({ questions: v }) }),
            h(ToggleRow, { label: '包含内部子代理任务提醒', checked: cfg.includeSubagents, disabled: state.saving, onChange: (v) => patch({ includeSubagents: v }) }),
          ),

          // 3. 卡片交互与停留时间
          h('div', { style: cardStyle },
            h('div', { style: sectionHeadingStyle }, '卡片交互与停留时间'),
            h(ToggleRow, { label: '完成通知附带快捷回复框', desc: '默认关闭，保持类似系统原生的纯通知体验。', checked: cfg.inputForCompleted, disabled: state.saving, onChange: (v) => patch({ inputForCompleted: v }) }),
            h(ToggleRow, { label: '出错 / 审查失败附带快捷回复框', desc: '默认关闭，仅显示对应操作按钮。', checked: cfg.inputForErrors, disabled: state.saving, onChange: (v) => patch({ inputForErrors: v }) }),
            h(ToggleRow, { label: '单选提问附带自定义输入框', checked: cfg.inputForQuestions, disabled: state.saving, onChange: (v) => patch({ inputForQuestions: v }) }),
            h('div', { style: rowStyle },
              h('div', null,
                h('div', { style: titleStyle }, '审批 / 报错默认折叠行数'),
                h('div', { style: descStyle }, '超出此行数的正文显示「展开全文」（1–10 行；纯完成通知固定 2 行）。'),
              ),
              h(NumberField, {
                title: '默认折叠显示行数',
                min: 1,
                max: 10,
                value: cfg.compactMaxLines ?? 3,
                disabled: state.saving,
                onCommit: (val) => patch({ compactMaxLines: val }),
              }),
            ),
            h('div', { style: rowStyle },
              h('div', null,
                h('div', { style: titleStyle }, '完成 / 错误通知停留秒数'),
                h('div', { style: descStyle }, '鼠标悬停或正在输入时自动暂停倒计时。'),
              ),
              h(NumberField, {
                title: '完成 / 错误通知停留秒数',
                min: 3,
                max: 600,
                value: Math.round((cfg.infoTimeoutMs ?? 10000) / 1000),
                disabled: state.saving,
                onCommit: (sec) => patch({ infoTimeoutMs: sec * 1000 }),
              }),
            ),
            h('div', { style: rowStyle },
              h('div', null,
                h('div', { style: titleStyle }, '审批 / 提问卡片等待秒数'),
                h('div', { style: descStyle }, '超时后卡片关闭并把请求原样交还 DSH 界面，绝不自动批准或拒绝。'),
              ),
              h(NumberField, {
                title: '审批 / 提问卡片等待秒数',
                min: 5,
                max: 600,
                value: Math.round((cfg.popupTimeoutMs ?? 300000) / 1000),
                disabled: state.saving,
                onCommit: (sec) => patch({ popupTimeoutMs: sec * 1000 }),
              }),
            ),
          ),

          // 4. 自动审批规则管理
          h('div', { style: cardStyle },
            h('div', { style: sectionHeadingStyle }, '自动审批管理'),
            h('div', { style: { ...descStyle, marginBottom: '10px' } }, '加入列表的工具在发起普通审批时会自动允许；从卡片菜单选择「含自动审查」的工具还会单独标记。可在弹窗右上角「…」一键添加。'),
            h('div', { style: { display: 'flex', gap: '8px', marginBottom: '10px' } },
              h('input', {
                type: 'text',
                placeholder: '输入工具名称，如 read_file、bash、pwsh…',
                value: toolInput,
                style: { ...inputStyle, flex: 1 },
                onChange: (e) => setToolInput(e.target.value),
                onKeyDown: (e) => {
                  if (e.key === 'Enter' && toolInput.trim() !== '') {
                    void store.post({ action: 'addAutoApproveTool', toolName: toolInput.trim() }, '已添加自动允许工具')
                    setToolInput('')
                  }
                },
              }),
              h('button', {
                type: 'button',
                disabled: state.saving || toolInput.trim() === '',
                style: btnStyle(false),
                onClick: () => {
                  if (toolInput.trim() === '') return
                  void store.post({ action: 'addAutoApproveTool', toolName: toolInput.trim() }, '已添加自动允许工具')
                  setToolInput('')
                },
              }, '添加'),
            ),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px' } },
              (cfg.autoApproveTools || []).length === 0
                ? h('span', { style: descStyle }, '暂无全局自动允许工具。')
                : (cfg.autoApproveTools || []).map((tool) => h(
                  'span',
                  { key: tool, style: chipStyle },
                  h('span', null, `${tool}${(cfg.autoReviewAutoApproveTools || []).some(item => item.toLowerCase() === tool.toLowerCase()) ? ' · 含自动审查' : ''}`),
                  h('button', {
                    type: 'button',
                    onClick: () => void store.post({ action: 'removeAutoApproveTool', toolName: tool }, `已移除 ${tool}`),
                    style: { border: 'none', background: 'transparent', cursor: 'pointer', color: 'inherit', padding: '0 2px', fontSize: '13px' },
                  }, '×'),
                )),
            ),
            h(ToggleRow, {
              label: '全局自动允许同时放行「自动审查」拦截',
              desc: '默认关闭，普通全局规则不会放行自动审查拦截；仅在完全信任列表中的全部工具时开启。卡片菜单里的「始终自动允许（含自动审查）」只针对该工具。',
              checked: cfg.autoApproveAutoReview,
              disabled: state.saving,
              onChange: (v) => patch({ autoApproveAutoReview: v }),
            }),
            sessionEntries.length > 0
              ? h('div', { style: { marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.16))' } },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' } },
                  h('span', { style: titleStyle }, '当前会话临时自动允许'),
                  h('button', {
                    type: 'button',
                    style: btnStyle(false),
                    onClick: () => void store.post({ action: 'clearSessionAutoApprove' }, '已清空会话自动允许规则'),
                  }, '全部清空'),
                ),
                sessionEntries.map(([sid, tools]) => h('div', { key: sid, style: { ...descStyle, display: 'flex', justifyContent: 'space-between', padding: '3px 0' } },
                  h('span', null, `${sid.slice(0, 18)}… : ${tools.join(', ')}`),
                  h('button', {
                    type: 'button',
                    style: { border: 'none', background: 'transparent', color: 'var(--dsw-alias-brand-primary, #3b62f6)', cursor: 'pointer', fontSize: '12px' },
                    onClick: () => void store.post({ action: 'clearSessionAutoApprove', sessionId: sid }, '已清除'),
                  }, '清除'),
                )),
              )
              : null,
          ),

          // 5. 已静音会话
          muted.length > 0
            ? h('div', { style: cardStyle },
              h('div', { style: sectionHeadingStyle }, '已静音的会话'),
              muted.map((sid) => h('div', { key: sid, style: rowStyle },
                h('span', { style: descStyle }, sid),
                h('button', {
                  type: 'button',
                  style: btnStyle(false),
                  onClick: () => void store.post({ action: 'unmuteSession', sessionId: sid }, '已恢复该会话提醒'),
                }, '恢复提醒'),
              )),
            )
            : null,
        )
      }
    }

    return {
      inject: ['uiWorkspace'],
      apply(ctx) {
        const isDesktop = window.location.protocol === 'dsh-app:' || window.location.hostname === 'app'
        if (!isDesktop) return
        let alive = true
        let lastEpoch = ''
        let lastSeq = 0
        let inFlight = false
        let wakePending = false
        let idleCount = 0
        let lastFocusSent = null
        let lastFocusAt = 0

        const reportFocus = (force = false) => {
          if (!alive) return
          const focused = Boolean(document.hasFocus() && !document.hidden)
          const now = Date.now()
          if (!force && lastFocusSent === focused && now - lastFocusAt < 8000) return
          lastFocusSent = focused
          lastFocusAt = now
          void fetch('/dsh-desktop-notify/focus', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ focused }),
          }).catch(() => {})
        }

        const poll = async () => {
          if (!alive) return
          if (inFlight) { wakePending = true; return }
          if (timer !== null) { window.clearTimeout(timer); timer = null }
          inFlight = true
          idleCount = Math.min(idleCount + 1, 4)
          try {
            const response = await fetch(`/dsh-desktop-notify/nav?seq=${lastSeq}&epoch=${encodeURIComponent(lastEpoch)}`, {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: AbortSignal.timeout(3000),
            })
            if (!response.ok) return
            const data = await response.json()
            if (!alive || !Number.isSafeInteger(data?.seq) || data.seq < 0) return
            if (typeof data.epoch === 'string' && data.epoch !== lastEpoch) {
              lastEpoch = data.epoch
              lastSeq = 0
            }
            if (data.seq < lastSeq) {
              lastSeq = 0
              return
            }
            if (data.seq > lastSeq) {
              // Do not acknowledge a navigation until the UI has accepted it.
              // Rejected attempts are retried only while the host retains the command.
              if (data.action === 'open-settings') {
                if (!await openNativeSettingsPanel()) return
              } else if (typeof data.sessionId === 'string' && data.sessionId !== '') {
                if (await ctx.uiWorkspace.openSession(data.sessionId) === false) return
              }
              lastSeq = data.seq
              idleCount = 0
            }
          } catch {
            // Host restart / HMR / page teardown: retry on the next tick.
          } finally {
            inFlight = false
            // Short bursts on focus and delivery. Even hidden, poll within the 10s TTL.
            const delay = wakePending ? 0 : idleCount < 4 ? 200 : document.hidden ? 1500 : 1000
            wakePending = false
            if (alive) timer = window.setTimeout(poll, delay)
          }
        }

        const onWindowFocus = () => {
          idleCount = 0
          reportFocus(true)
          void poll()
        }
        const onWindowBlur = () => reportFocus(true)
        const onVisibilityChange = () => {
          reportFocus(true)
          if (!document.hidden) { idleCount = 0; void poll() }
        }

        let timer = null
        let heartbeat = null
        let initial = null
        let settingsDisposer = null

        const stopRuntime = () => {
          alive = false
          window.removeEventListener('focus', onWindowFocus)
          window.removeEventListener('blur', onWindowBlur)
          document.removeEventListener('visibilitychange', onVisibilityChange)
          if (timer !== null) { window.clearTimeout(timer); timer = null }
          if (heartbeat !== null) { window.clearInterval(heartbeat); heartbeat = null }
          if (initial !== null) { window.clearTimeout(initial); initial = null }
        }

        const startRuntime = () => {
          if (!alive) return
          window.addEventListener('focus', onWindowFocus)
          window.addEventListener('blur', onWindowBlur)
          document.addEventListener('visibilitychange', onVisibilityChange)
          heartbeat = window.setInterval(() => {
            if (!document.hidden) reportFocus(false)
          }, 10_000)
          initial = window.setTimeout(() => {
            reportFocus(true)
            void poll()
          }, 100)

          // Zero-eyesore native Settings section only (never pollutes composer or sidebar).
          if (React && h && typeof ctx.inject === 'function') {
            const store = createStore()
            const SettingsComponent = buildSettingsComponent(store)
            ctx.inject(['slots'], (scope) => {
              try {
                settingsDisposer = scope.effect(() => scope.slots.inject('settings.section', () => {
                  try {
                    return scope.slots.register({
                      name: 'settings.section',
                      id: 'desktop-notify',
                      order: 210,
                      label: '桌面提醒',
                    }, SettingsComponent)
                  } catch (e) {
                    console.warn(LOG, 'settings section register skipped', e)
                    return () => {}
                  }
                }), 'desktop-notify settings section')
              } catch (e) {
                console.warn(LOG, 'slots inject skipped', e)
              }
            })
          }
        }

        // Probe Host availability once before starting pollers so non-Windows
        // (Linux/macOS) or disabled Host profiles never spam 404 requests.
        void fetch('/dsh-desktop-notify/ping', { credentials: 'same-origin', cache: 'no-store' })
          .then((res) => {
            if (!alive) return
            if (res.ok) startRuntime()
          })
          .catch(() => { /* Host plugin inactive on this platform/profile */ })

        ctx.effect(() => () => {
          stopRuntime()
          try { settingsDisposer?.() } catch { /* already disposed */ }
        }, 'desktop-notify navigation and focus')
      },
    }
  },
})
