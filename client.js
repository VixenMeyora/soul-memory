/**
 * 人格与记忆 · 客户端半
 *
 * 一个面板，五个页签：人格 / 用户画像 / 记忆 / 档案 / 来源。
 * 取数走宿主注册的 /soul/* 与 /memory/*；带 /api/ 前缀的那组是桌面端
 * IPC 桥转发的同一批路由，两个都试，谁通用谁。
 *
 * ⚠️ 本文件 window.__ModuleLoader__.load({ id }) 里的 id 必须严格等于
 *    package.json 的 "name"（当前 @local/soul-memory）。改包名时必须同步改这里，
 *    否则客户端条目激活失败，**整个桌面端会打不开**。
 *
 * 防御原则：本文件的任何异常都不能冒泡到模块层（会连累启动）。
 * 所有注册都包 try/catch，取数失败只显示错误文案。
 */
window.__ModuleLoader__.load({
  id: '@local/soul-memory',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const SOUL_STATE = ['/api/soul/state', '/soul/state']
    const SOUL_SAVE = ['/api/soul/save', '/soul/save']
    const SOUL_UNDO = ['/api/soul/undo', '/soul/undo']
    const MEMORY_STATE = ['/api/memory/state', '/memory/state']
    const MEMORY_SAVE = ['/api/memory/save', '/memory/save']
    const POLL_MS = 2000

    const TABS = [
      { key: 'soul', label: '人格' },
      { key: 'user', label: '用户画像' },
      { key: 'playbook', label: '操作' },
      { key: 'memory', label: '记忆' },
      { key: 'archive', label: '档案' },
      { key: 'reference', label: '来源' },
    ]

    const PLACEHOLDER = {
      soul: 'AI 助手人设：身份、性格、说话风格、行为方式、价值观与边界。\n\n每个 "## 小标题" 是一个板块，空板块会被忽略，HTML 注释不会进入提示词。',
      user: '用户画像：## 已确认 记录确定的事实，## 猜想 记录可能正确但还没确认的事。',
      playbook: '常用操作手册：每次动手前都该知道的命令、路径、权限、门道（例如「沙箱下 pwsh 报错要走 danger-full-access」）。',
      memory: '记忆：## 最近的事 新的写在最上面，## 归档索引 记录已经搬进档案的内容。',
      archive: '档案：不常驻的长内容，需要时用 memory search 检索。',
      reference: '来源索引：记录 SOUL / USER / 操作手册 / 档案里每条设定的出处，不常驻，按需检索。',
    }

    const styles = {
      page: {
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        height: '100%',
        minHeight: 0,
        padding: '24px 32px',
        boxSizing: 'border-box',
      },
      header: { display: 'flex', flexDirection: 'column', gap: '4px' },
      title: { margin: 0, fontSize: '18px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      path: {
        margin: 0,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '12px',
        color: 'var(--dsw-alias-label-secondary)',
        wordBreak: 'break-all',
      },
      tabs: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
      tab: {
        height: '30px',
        padding: '0 12px',
        fontSize: '13px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        cursor: 'pointer',
      },
      tabActive: {
        height: '30px',
        padding: '0 12px',
        fontSize: '13px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-brand-primary)',
        background: 'transparent',
        color: 'var(--dsw-alias-brand-primary)',
        cursor: 'pointer',
        fontWeight: 600,
      },
      toolbar: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      button: {
        height: '32px',
        padding: '0 14px',
        fontSize: '13px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
      },
      primary: {
        height: '32px',
        padding: '0 14px',
        fontSize: '13px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-brand-primary)',
        background: 'transparent',
        color: 'var(--dsw-alias-brand-primary)',
        cursor: 'pointer',
        fontWeight: 600,
      },
      status: { fontSize: '12.5px', color: 'var(--dsw-alias-label-secondary)' },
      statusWarn: { fontSize: '12.5px', color: 'var(--dsw-alias-state-warning-primary)' },
      statusError: { fontSize: '12.5px', color: 'var(--dsw-alias-state-error-primary)' },
      error: { fontSize: '12.5px', color: 'var(--dsw-alias-state-error-primary)' },
      editor: {
        flex: 1,
        minHeight: '42vh',
        width: '100%',
        boxSizing: 'border-box',
        padding: '14px',
        resize: 'none',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '13px',
        lineHeight: 1.7,
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '10px',
        outline: 'none',
      },
      hint: {
        margin: 0,
        fontSize: '12px',
        lineHeight: 1.6,
        color: 'var(--dsw-alias-label-secondary)',
      },
    }

    function formatStamp(value) {
      if (!value) return ''
      try {
        return new Date(value).toLocaleString('zh-CN')
      } catch (error) {
        return String(value)
      }
    }

    async function getFirst(urls) {
      for (const url of urls) {
        try {
          const response = await fetch(url, { cache: 'no-store' })
          if (!response.ok) continue
          const data = await response.json()
          if (data && data.ok) return data
        } catch (error) {
          /* 换下一个地址 */
        }
      }
      return null
    }

    async function postFirst(urls, body) {
      let lastError = ''
      for (const url of urls) {
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            cache: 'no-store',
            body: JSON.stringify(body || {}),
          })
          const data = await response.json().catch(() => null)
          if (response.ok && data && data.ok) return data
          lastError = data && data.error ? String(data.error) : 'HTTP ' + response.status
        } catch (caught) {
          lastError = caught && caught.message ? caught.message : String(caught)
        }
      }
      throw new Error(lastError || '请求失败')
    }

    /** 当前页签对应的正文。 */
    function textOf(key, soulState, memoryState) {
      if (key === 'soul') {
        return soulState && typeof soulState.text === 'string' ? soulState.text : ''
      }
      const file = memoryState && memoryState.files ? memoryState.files[key] : null
      return file && typeof file.text === 'string' ? file.text : ''
    }

    /** 当前页签的字数预算；null 表示不常驻、不限字数。 */
    function budgetOf(key, soulState, memoryState) {
      if (key === 'soul') {
        return soulState && Number.isFinite(soulState.maxChars) ? soulState.maxChars : 2500
      }
      const file = memoryState && memoryState.files ? memoryState.files[key] : null
      return file && Number.isFinite(file.budget) ? file.budget : null
    }

    /** 侧栏图标：宿主传入 { size, active }，用 currentColor 跟随主题。 */
    function CorpusIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 18
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        style: { display: 'block' },
      },
        h('path', { key: 'shape', d: 'M12 3.2 19 6v5.8c0 4-2.9 7.4-7 8.9-4.1-1.5-7-4.9-7-8.9V6l7-2.8Z' }),
        h('circle', { key: 'eye-l', cx: 9.9, cy: 9.7, r: 0.85, fill: 'currentColor', stroke: 'none' }),
        h('circle', { key: 'eye-r', cx: 14.1, cy: 9.7, r: 0.85, fill: 'currentColor', stroke: 'none' }),
        h('path', { key: 'mouth', d: 'M9.8 13.6c1.4.9 3 .9 4.4 0' }),
      )
    }

    function CorpusPanel() {
      const [soulState, setSoulState] = React.useState(null)
      const [memoryState, setMemoryState] = React.useState(null)
      const [tab, setTab] = React.useState('soul')
      const [draft, setDraft] = React.useState('')
      const [failure, setFailure] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const dirtyRef = React.useRef(false)
      const [dirty, setDirty] = React.useState(false)
      const tabRef = React.useRef('soul')
      const soulRef = React.useRef(null)
      const memoryRef = React.useRef(null)
      const baselineRef = React.useRef('')

      const markDirty = value => {
        dirtyRef.current = value
        setDirty(value)
      }

      const pull = async () => {
        const [soul, memory] = await Promise.all([getFirst(SOUL_STATE), getFirst(MEMORY_STATE)])
        if (!soul && !memory) {
          setFailure('拿不到人格与记忆文件（面板路由不可用）')
          return
        }
        setFailure('')
        if (soul) {
          soulRef.current = soul
          setSoulState(soul)
        }
        if (memory) {
          memoryRef.current = memory
          setMemoryState(memory)
        }
        if (!dirtyRef.current) {
          const text = textOf(tabRef.current, soulRef.current, memoryRef.current)
          baselineRef.current = text
          setDraft(text)
          setDirty(false)
        }
      }

      React.useEffect(() => {
        let disposed = false
        const tick = async () => {
          if (disposed) return
          await pull()
        }
        tick()
        const timer = setInterval(tick, POLL_MS)
        const onWake = () => {
          if (!document.hidden) tick()
        }
        window.addEventListener('focus', onWake)
        document.addEventListener('visibilitychange', onWake)
        return () => {
          disposed = true
          clearInterval(timer)
          window.removeEventListener('focus', onWake)
          document.removeEventListener('visibilitychange', onWake)
        }
      }, [])

      const confirmDiscard = message => {
        if (!dirtyRef.current) return true
        return window.confirm(message || '当前有未保存的修改，继续操作会丢弃它们。确定？')
      }

      const switchTab = key => {
        if (key === tab) return
        if (!confirmDiscard('当前页有未保存的修改，切换会丢弃它们。确定切换？')) return
        tabRef.current = key
        setTab(key)
        setNotice('')
        const text = textOf(key, soulRef.current, memoryRef.current)
        baselineRef.current = text
        setDraft(text)
        markDirty(false)
      }

      const save = async () => {
        if (busy) return
        setBusy(true)
        setNotice('')
        try {
          // 保存前先拉一次最新内容：如果外部手改过，别无声覆盖
          const latest = await getFirst(tab === 'soul' ? SOUL_STATE : MEMORY_STATE)
          const latestText = tab === 'soul'
            ? (latest && typeof latest.text === 'string' ? latest.text : null)
            : (latest && latest.files && latest.files[tab] && typeof latest.files[tab].text === 'string'
              ? latest.files[tab].text
              : null)
          if (latestText !== null && latestText !== baselineRef.current) {
            const label = (TABS.find(item => item.key === tab) || {}).label || tab
            const ok = window.confirm('「' + label + '」已被外部修改。覆盖会丢失外部修改，建议先「重新载入」。仍要覆盖？')
            if (!ok) {
              setBusy(false)
              return
            }
          }

          if (tab === 'soul') {
            const data = await postFirst(SOUL_SAVE, { text: draft })
            soulRef.current = data
            setSoulState(data)
            const text = typeof data.text === 'string' ? data.text : draft
            baselineRef.current = text
            setDraft(text)
          } else {
            const data = await postFirst(MEMORY_SAVE, { file: tab, text: draft })
            memoryRef.current = data
            setMemoryState(data)
            const file = data && data.files ? data.files[tab] : null
            baselineRef.current = file && typeof file.text === 'string' ? file.text : draft
          }
          markDirty(false)
          setFailure('')
          setNotice('已保存，下一轮对话即生效')
        } catch (error) {
          setFailure('保存失败：' + (error && error.message ? error.message : String(error)))
        } finally {
          setBusy(false)
        }
      }

      const undo = async () => {
        if (busy) return
        if (dirtyRef.current) {
          setFailure('当前有未保存的修改，先保存或重新载入后再撤销。')
          return
        }
        setBusy(true)
        setNotice('')
        try {
          const data = await postFirst(SOUL_UNDO, {})
          soulRef.current = data
          setSoulState(data)
          const text = typeof data.text === 'string' ? data.text : ''
          baselineRef.current = text
          setDraft(text)
          markDirty(false)
          setFailure('')
          setNotice('已撤销上一次修改')
        } catch (error) {
          setFailure('撤销失败：' + (error && error.message ? error.message : String(error)))
        } finally {
          setBusy(false)
        }
      }

      const reload = async () => {
        if (!confirmDiscard('当前有未保存的修改，重新载入会丢弃它们。确定？')) return
        markDirty(false)
        await pull()
        setNotice('已重新载入')
      }

      const soulPath = soulState && typeof soulState.path === 'string' ? soulState.path : ''
      const memoryDir = memoryState && typeof memoryState.dir === 'string' ? memoryState.dir : ''
      const memoryFile = memoryState && memoryState.files ? memoryState.files[tab] : null
      const path = tab === 'soul'
        ? soulPath
        : (memoryFile && memoryFile.name ? memoryDir + '\\' + memoryFile.name : memoryDir)

      const budget = budgetOf(tab, soulState, memoryState)
      const used = draft.length
      const percent = budget ? Math.round((used / budget) * 100) : 0
      const usageStyle = !budget
        ? styles.status
        : (percent >= 90 ? styles.statusError : (percent >= 70 ? styles.statusWarn : styles.status))

      const stamp = tab === 'soul'
        ? (soulState && typeof soulState.updatedAt === 'string' ? soulState.updatedAt : '')
        : (memoryFile && typeof memoryFile.updatedAt === 'string' ? memoryFile.updatedAt : '')

      return h('div', { style: styles.page },
        h('div', { style: styles.header },
          h('h1', { style: styles.title }, '人格与记忆'),
          path ? h('p', { style: styles.path }, path) : null,
        ),
        h('div', { style: styles.tabs },
          ...TABS.map(item => h('button', {
            key: item.key,
            type: 'button',
            style: item.key === tab ? styles.tabActive : styles.tab,
            onClick: () => switchTab(item.key),
          }, item.label)),
        ),
        h('div', { style: styles.toolbar },
          h('button', {
            type: 'button',
            style: styles.primary,
            disabled: busy || !dirty,
            onClick: save,
          }, busy ? '处理中…' : '保存'),
          tab === 'soul'
            ? h('button', { type: 'button', style: styles.button, disabled: busy, onClick: undo }, '撤销上一版')
            : null,
          h('button', { type: 'button', style: styles.button, disabled: busy, onClick: reload }, '重新载入'),
          h('span', { style: styles.status },
            notice || (dirty ? '有未保存的修改' : (stamp ? '最后修改：' + formatStamp(stamp) : ''))),
          h('span', { style: usageStyle },
            budget
              ? used + ' / ' + budget + ' 字' + (percent >= 70 ? '（' + percent + '%，该整理了）' : '')
              : used + ' 字（不常驻，不限字数）'),
        ),
        failure ? h('div', { style: styles.error }, failure) : null,
        h('textarea', {
          style: styles.editor,
          value: draft,
          spellCheck: false,
          placeholder: PLACEHOLDER[tab] || '',
          onChange: event => {
            setDraft(event.target.value)
            markDirty(true)
            setNotice('')
          },
        }),
        h('p', { style: styles.hint },
          tab === 'soul'
            ? '「人格」就是 SOUL，注入系统提示最前端，优先级高于其他所有指令；只有你明确要求或整理时逐条确认才会改，保存后下一轮对话生效。'
            : (tab === 'reference'
              ? '「来源」记录各条设定的出处，不常驻，需要时用 memory search 检索；删除设定时对应来源会一起清理。'
              : (tab === 'playbook'
                ? '「操作」是常用操作手册，每轮随系统提示注入；每次动手前都该知道的命令、路径、权限放这里，不要只放档案。'
                : '「用户画像」「操作手册」和「记忆」每轮随系统提示注入，排在人设之后；各有独立预算，超出预算的部分不会输入。'
                  + '「档案」和「来源」不常驻，只在检索时读取。保存后立即生效。'))),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        try {
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: 'soul-memory',
            order: 30,
            label: '人格与记忆',
          }, CorpusIcon))
        } catch (error) {
          console.error('[soul-memory] 侧栏图标注册失败', error)
        }
        try {
          ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: 'soul-memory',
          }, CorpusPanel))
        } catch (error) {
          console.error('[soul-memory] 主面板注册失败', error)
        }
      },
    }
  },
})
