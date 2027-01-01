/**
 * @local/soul-memory —— 人格与记忆。
 *
 * SOUL 域：用户亲自写的宪法，注入系统提示最前端，优先级最高。
 * 记忆域：用户画像 + 记忆 + 档案 + 来源索引，排在 SOUL 之后。
 *
 * 五个文件放在同一个数据目录；旧版 persona/ 与 memory/ 里的数据
 * 在第一次加载时自动复制过来，旧文件保留不动。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createSoul, DEFAULT_ORDER as SOUL_ORDER, DEFAULT_MAX_CHARS } from './soul.js'
import {
  createMemory,
  DEFAULT_ORDER as MEMORY_ORDER,
  DEFAULT_USER_BUDGET,
  DEFAULT_PLAYBOOK_BUDGET,
  DEFAULT_MEMORY_BUDGET,
  DEFAULT_WARN_AT,
  DEFAULT_CRITICAL_AT,
} from './memory.js'
import { sendJson, readBody, guardLoopback } from './http.js'
import { createSettings, SETTING_LIMITS, SETTING_FIELDS, DEFAULT_SELF_CHECK_EVERY } from './settings.js'
import { parseSections, joinSections } from './md.js'

export const inject = ['tools', 'systemPrompt', 'webServer']

function pickOrder(candidates, fallback) {
  for (const value of candidates) {
    if (Number.isFinite(value)) return value
  }
  return fallback
}

function pickString(candidates) {
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function pickNumber(candidates, fallback) {
  for (const value of candidates) {
    if (Number.isFinite(value) && value > 0) return value
  }
  return fallback
}

function pickNonNegative(candidates, fallback) {
  for (const value of candidates) {
    if (Number.isInteger(value) && value >= 0) return value
  }
  return fallback
}

const SELF_CHECK_KIND = 'soul-memory-self-check'
const SELF_CHECK_TEXT = '本轮做一次轻量自检：回看最近对话，有值得长期留下的事实或结果，就调用 memory 工具 action=save 存一条进「最近的事」；没有就略过。操作类经验写回技能、记忆不留回声。不要整理、不要归档、不要动 SOUL / USER / PLAYBOOK。'
const TIDY_PROMPT = '请加载 memory-tidy 技能，整理长期记忆：先统计各文件字数与占用，把「最近的事」等条目编号列出来，逐条给出建议去向和理由，等我确认后再动手。在这一步不要修改任何文件。'

/** 与宿主 createUserMessage 结构一致：一条带稳定 id 的 user 角色注入消息，source 标明是本插件。 */
function selfCheckMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: '<system-reminder>\n' + text + '\n</system-reminder>' }],
    source: { kind: SELF_CHECK_KIND, form: 'snapshot', sections: [{ name: 'self-check', text }] },
  }
}

/** 本地日期 YYYY-MM-DD。 */
const today = () => {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return now.getFullYear() + '-' + month + '-' + day
}

/** 旧 persona.md → SOUL.md：一级标题改成 "# SOUL"，去掉「用户偏好」板块（偏好归 USER）。 */
function migrateSoul(text) {
  const doc = parseSections(text)
  const head = ['# SOUL']
  for (const line of doc.head) {
    if (/^#[ \t]+/.test(line)) continue
    head.push(line)
  }
  const sections = doc.sections
    .filter(section => section.title !== '用户偏好')
    .map(section => ({ title: section.title, lines: section.lines }))
  return joinSections(head, sections)
}

/** 旧 USER.md（称呼 / 喜好 / 习惯与雷区）→ 新结构，旧内容原样放进「待整理」。 */
function migrateUser(text) {
  const doc = parseSections(text)
  const rows = []
  for (const section of doc.sections) {
    const lines = section.lines.map(line => line.trim()).filter(Boolean)
    for (const line of lines) {
      const item = line.replace(/^[-*]\s+/, '')
      rows.push('- [' + section.title + '] ' + item)
    }
  }
  return '# 用户画像\n\n## 已确认\n\n## 猜想\n\n## 待整理（迁移自旧画像）\n\n'
    + (rows.length ? rows.join('\n') : '- （旧画像为空）')
    + '\n'
}

/** 旧 MEMORY.md（约定 / 最近的事 / 归档索引）→ 新结构：「最近的事」反转，约定交给档案待整理。 */
function migrateMemory(text) {
  const doc = parseSections(text)
  let indexLines = []
  let recent = []
  const agreed = []
  for (const section of doc.sections) {
    const lines = section.lines.map(line => line.trim()).filter(Boolean)
    if (section.title === '最近的事') recent = lines
    else if (section.title === '归档索引') indexLines = lines
    else if (section.title === '约定') agreed.push(...lines)
    else if (lines.length) {
      agreed.push(...lines.map(line => '- [' + section.title + '] ' + line.replace(/^[-*]\s+/, '')))
    }
  }
  recent.reverse()
  const memory = '# 记忆\n\n## 归档索引\n\n'
    + (indexLines.length ? indexLines.join('\n') : '')
    + '\n\n## 最近的事\n\n'
    + (recent.length ? recent.join('\n') : '')
    + '\n'
  return { memory, agreed }
}

function migrateArchive(text, agreed) {
  const base = String(text || '').trimEnd() || '# 档案（不常驻，需要时用 memory search 检索）'
  const block = '## 待整理（迁移自旧约定）\n\n'
    + (agreed.length ? agreed.join('\n') : '- （无）')
  return base + '\n\n' + block + '\n'
}

function migrateReference(files) {
  const stamp = today()
  const sources = {}
  if (files.includes('SOUL.md')) {
    sources.soul = '- [全部] ← ' + stamp + ' 从旧 persona/persona.md 迁移'
  }
  if (files.includes('USER.md')) {
    sources.user = '- [全部] ← ' + stamp + ' 从旧 USER.md 迁移，待整理时补细化'
  }
  if (files.includes('ARCHIVE.md')) {
    sources.archive = '- [待整理/旧约定] ← ' + stamp + ' 从旧 MEMORY.md 的「约定」板块迁移'
  }
  return '# 来源索引（不常驻，按需检索）\n\n## SOUL 来源\n\n'
    + (sources.soul || '')
    + '\n\n## USER 来源\n\n'
    + (sources.user || '')
    + '\n\n## ARCHIVE 来源\n\n'
    + (sources.archive || '')
    + '\n'
}

/** 第一次加载时把旧数据复制到新目录；旧文件保留不动。 */
function migrateLegacy({ dir, home }) {
  const legacyDir = join(home, 'memory')
  const legacySoul = join(home, 'persona', 'persona.md')
  const migrated = []

  try {
    mkdirSync(dir, { recursive: true })

    const soulPath = join(dir, 'SOUL.md')
    if (!existsSync(soulPath) && existsSync(legacySoul)) {
      writeFileSync(soulPath, migrateSoul(readFileSync(legacySoul, 'utf8')), 'utf8')
      const oldHistory = legacySoul + '.history.json'
      if (existsSync(oldHistory) && !existsSync(soulPath + '.history.json')) {
        writeFileSync(soulPath + '.history.json', readFileSync(oldHistory, 'utf8'), 'utf8')
      }
      migrated.push('SOUL.md')
    }

    const userPath = join(dir, 'USER.md')
    const oldUserPath = join(legacyDir, 'USER.md')
    if (!existsSync(userPath) && existsSync(oldUserPath)) {
      writeFileSync(userPath, migrateUser(readFileSync(oldUserPath, 'utf8')), 'utf8')
      migrated.push('USER.md')
    }

    const memPath = join(dir, 'MEMORY.md')
    const arcPath = join(dir, 'ARCHIVE.md')
    const oldMemPath = join(legacyDir, 'MEMORY.md')
    const oldArcPath = join(legacyDir, 'ARCHIVE.md')

    if (!existsSync(memPath) && existsSync(oldMemPath)) {
      const oldMem = readFileSync(oldMemPath, 'utf8')
      const oldArc = existsSync(oldArcPath) ? readFileSync(oldArcPath, 'utf8') : ''
      const result = migrateMemory(oldMem)
      writeFileSync(memPath, result.memory, 'utf8')
      writeFileSync(arcPath, migrateArchive(oldArc, result.agreed), 'utf8')
      migrated.push('MEMORY.md', 'ARCHIVE.md')
    } else if (!existsSync(arcPath) && existsSync(oldArcPath)) {
      writeFileSync(arcPath, readFileSync(oldArcPath, 'utf8'), 'utf8')
      migrated.push('ARCHIVE.md')
    }

    const refPath = join(dir, 'REFERENCE.md')
    if (!existsSync(refPath) && migrated.length > 0) {
      writeFileSync(refPath, migrateReference(migrated), 'utf8')
      migrated.push('REFERENCE.md')
    }
  } catch (error) {
    console.error('[soul-memory] 旧数据迁移失败', error)
  }

  return migrated
}

export function apply(ctx, config = {}) {
  const settings = config && typeof config === 'object' ? config : {}
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')

  const soulSettings = settings.soul && typeof settings.soul === 'object' && !Array.isArray(settings.soul)
    ? settings.soul
    : {}
  const memorySettings = settings.memory && typeof settings.memory === 'object' && !Array.isArray(settings.memory)
    ? settings.memory
    : {}

  const soulEnabled = soulSettings.enabled !== false
  const memoryEnabled = memorySettings.enabled !== false

  const soulOrder = pickOrder([soulSettings.order], SOUL_ORDER)
  const memoryOrder = pickOrder([memorySettings.order, settings.order], soulOrder + 100)
  if (memoryOrder <= soulOrder) {
    console.warn(
      '[soul-memory] 记忆的 order(' + memoryOrder + ') 不晚于 SOUL 的 order(' + soulOrder + ')，'
      + '记忆会盖在 SOUL 前面，请检查配置。'
    )
  }

  const dir = pickString([memorySettings.dir, settings.dir]) || join(home, 'soul-memory')
  const soulFile = pickString([soulSettings.file]) || join(dir, 'SOUL.md')

  const maxChars = pickNumber([soulSettings.maxChars], DEFAULT_MAX_CHARS)
  const userBudget = pickNumber([memorySettings.userBudget], DEFAULT_USER_BUDGET)
  const playbookBudget = pickNumber([memorySettings.playbookBudget], DEFAULT_PLAYBOOK_BUDGET)
  const memoryBudget = pickNumber([memorySettings.memoryBudget], DEFAULT_MEMORY_BUDGET)
  const warnAt = pickNumber([memorySettings.warnAt], DEFAULT_WARN_AT)
  const criticalAt = pickNumber([memorySettings.criticalAt], DEFAULT_CRITICAL_AT)
  const selfCheckEveryDefault = pickNonNegative(
    [memorySettings.selfCheckEvery, settings.selfCheckEvery],
    DEFAULT_SELF_CHECK_EVERY,
  )

  // 先把旧数据搬过来，再建两个域。
  migrateLegacy({ dir, home })

  const runtimeSettings = createSettings({
    dir,
    defaults: {
      selfCheckEvery: selfCheckEveryDefault,
      soulMaxChars: maxChars,
      userBudget,
      playbookBudget,
      memoryBudget,
    },
  })

  const panel = { route: null, hits: 0 }

  const memory = memoryEnabled
    ? createMemory({
      dir,
      order: memoryOrder,
      userBudget,
      playbookBudget,
      memoryBudget,
      getSettings: () => runtimeSettings.read(),
      warnAt,
      criticalAt,
      panel,
    })
    : null
  const soul = soulEnabled
    ? createSoul({
      file: soulFile,
      order: soulOrder,
      maxChars,
      getMaxChars: () => runtimeSettings.read().soulMaxChars,
      panel,
      onSource: memory ? memory.writeReference : undefined,
    })
    : null

  // ── 周期自检：每 N 轮用户输入的那一步，追加一条一次性 system-reminder ──
  // 只提醒模型「回看并决定是否 save」，不自动写、不整理、不弹窗；轮数来自 pre-step 的 turn。
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      const signal = payload && payload.signal
      if (!decision || decision.kind === 'reject' || (signal && signal.aborted) || memory === null) return decision
      const interval = runtimeSettings.read().selfCheckEvery
      const turn = payload && payload.turn
      if (!interval || !Number.isFinite(turn) || turn <= 0 || turn % interval !== 0) return decision
      const messages = Array.isArray(decision.messages) ? decision.messages : []
      const hasUserInput = messages.some(message => message && message.source && message.source.kind === 'user')
      if (!hasUserInput) return decision
      if (messages.some(message => message && message.source && message.source.kind === SELF_CHECK_KIND)) return decision
      return { ...decision, messages: messages.concat(selfCheckMessage(SELF_CHECK_TEXT)) }
    } catch (error) {
      console.error('[soul-memory] 自检注入失败', error)
      return decision
    }
  })

  // ── 设置与「开新对话整理记忆」的宿主路由 ──────────────────────────
  const settingsView = () => ({
    ok: true,
    file: runtimeSettings.file,
    settings: runtimeSettings.read(),
    defaults: runtimeSettings.defaults,
    limits: SETTING_LIMITS,
  })
  const settingsHandlers = {
    state(req, res) {
      if (!guardLoopback(req, res)) return
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      sendJson(res, 200, settingsView())
    },
    async save(req, res) {
      if (!guardLoopback(req, res)) return
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      try {
        const payload = JSON.parse(await readBody(req, 20000))
        const patch = payload && typeof payload === 'object' ? payload : {}
        const source = patch.settings && typeof patch.settings === 'object' ? patch.settings : patch
        const picked = {}
        for (const field of SETTING_FIELDS) {
          if (field in source) picked[field] = source[field]
        }
        runtimeSettings.update(picked)
        sendJson(res, 200, settingsView())
      } catch (error) {
        const reason = error && error.message ? error.message : String(error)
        sendJson(res, 400, { ok: false, error: reason })
      }
    },
  }
  const tidyHandlers = {
    async create(req, res) {
      if (!guardLoopback(req, res)) return
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      try {
        const controller = ctx.get('sessionController')
        if (!controller || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
          sendJson(res, 503, { ok: false, error: '当前宿主没有 sessionController 服务，无法新开对话' })
          return
        }
        const created = await controller.create({})
        const sessionId = created && created.sessionId
        if (!sessionId) throw new Error('宿主没有返回新会话 id')
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(20000)
          : undefined
        await controller.prompt({
          requestId: randomUUID(),
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: TIDY_PROMPT }],
        }, signal)
        sendJson(res, 200, { ok: true, sessionId })
      } catch (error) {
        const reason = error && error.message ? error.message : String(error)
        sendJson(res, 500, { ok: false, error: '开新对话失败：' + reason })
      }
    },
  }

  // ── 侧栏面板的宿主路由 ──────────────────────────────────────────
  const web = ctx.get('webServer')
  if (web && typeof web.register === 'function') {
    const guarded = handler => async (req, res) => {
      panel.hits += 1
      try {
        await handler(req, res)
      } catch (error) {
        const reason = error && error.message ? error.message : String(error)
        try {
          sendJson(res, 500, { ok: false, error: reason })
        } catch {
          /* 响应已发出，忽略 */
        }
      }
    }
    const table = [
      ...(soul ? soul.routes() : []),
      ...(memory ? memory.routes() : []),
      ['/api/memory/settings', settingsHandlers.state],
      ['/memory/settings', settingsHandlers.state],
      ['/api/memory/settings/save', settingsHandlers.save],
      ['/memory/settings/save', settingsHandlers.save],
      ['/api/memory/tidy', tidyHandlers.create],
      ['/memory/tidy', tidyHandlers.create],
    ]
    for (const [path, handler] of table) {
      try {
        ctx.effect(() => web.register({ kind: 'exact', path, handler: guarded(handler) }))
        if (panel.route === null) panel.route = path
      } catch (error) {
        console.error('[soul-memory] 无法注册路由 ' + path, error)
      }
    }
  }

  // ── 两个工具 ────────────────────────────────────────────────────
  if (soul) ctx.tools.register(soul.tool())
  if (memory) ctx.tools.register(memory.tool())

  // ── 系统提示：SOUL 在前、记忆在后，先后由各自 order 保证 ──────────
  const sections = [
    ...(soul ? soul.promptSections() : []),
    ...(memory ? memory.promptSections() : []),
  ]
  for (const section of sections) ctx.systemPrompt.section(section)

  // ── 内置技能：memory-tidy（跟插件一起发布）─────────────────────
  const skills = ctx.get('skills')
  const skillFile = fileURLToPath(new URL('./skill/SKILL.md', import.meta.url))
  if (skills && typeof skills.register === 'function' && existsSync(skillFile)) {
    try {
      const content = readFileSync(skillFile, 'utf8')
      ctx.effect(() => skills.register({
        name: 'memory-tidy',
        description:
          '整理长期记忆：列出待处理条目并逐条给出建议（忘却 / 转已确认 / 留作猜想 / 进 SOUL / 进档案），'
          + '用户确认后执行。触发词：整理记忆、记忆满了、清理记忆。',
        content,
        source: 'bundled',
        resourceBase: { kind: 'directory', path: fileURLToPath(new URL('./skill/', import.meta.url)) },
      }))
    } catch (error) {
      console.error('[soul-memory] 技能注册失败', error)
    }
  }
}
