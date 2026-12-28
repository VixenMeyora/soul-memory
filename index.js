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
import { sendJson } from './http.js'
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

  // 先把旧数据搬过来，再建两个域。
  migrateLegacy({ dir, home })

  const panel = { route: null, hits: 0 }

  const memory = memoryEnabled
    ? createMemory({ dir, order: memoryOrder, userBudget, playbookBudget, memoryBudget, warnAt, criticalAt, panel })
    : null
  const soul = soulEnabled
    ? createSoul({
      file: soulFile,
      order: soulOrder,
      maxChars,
      panel,
      onSource: memory ? memory.writeReference : undefined,
    })
    : null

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
