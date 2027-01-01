/**
 * 记忆域 —— 分层长期记忆，优先级低于 SOUL。
 *
 * 五份文件：
 *   USER.md       用户画像：已确认的事实 + 猜想 —— 常驻
 *   PLAYBOOK.md   常用操作手册：高频命令、路径、权限、门道 —— 常驻
 *   MEMORY.md     记忆：归档索引 + 最近的事（新的在前）—— 常驻
 *   ARCHIVE.md    档案：低频经验、旧内容 —— 不常驻，按需检索
 *   REFERENCE.md  来源索引：SOUL / USER / PLAYBOOK / ARCHIVE 条目的出处 —— 不常驻，按需检索
 *
 * 用户画像、操作手册与记忆各自独立预算，互不挤占；占用 70% / 90% 时提醒整理。
 * 「最近的事」新记录插到最上面，截断时切掉的是最旧的尾巴。
 */
import { join } from 'node:path'
import { parseSections, joinSections, bodyOf, sectionText, appendNote, prependNote, removeNote, replaceNote } from './md.js'
import { createFileBox, createHistory } from './store.js'
import { readBody, guardLoopback, sendJson } from './http.js'

export const DEFAULT_ORDER = -1900
export const DEFAULT_USER_BUDGET = 2000
export const DEFAULT_PLAYBOOK_BUDGET = 1000
export const DEFAULT_MEMORY_BUDGET = 3000
export const DEFAULT_WARN_AT = 0.7
export const DEFAULT_CRITICAL_AT = 0.9

const HISTORY_LIMIT = 100
const RECENT_SECTION = '最近的事'
const INDEX_SECTION = '归档索引'
const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}[：: ]/

const FILE_KEYS = ['user', 'playbook', 'memory', 'archive', 'reference']
const NAME_OF = { user: 'USER.md', playbook: 'PLAYBOOK.md', memory: 'MEMORY.md', archive: 'ARCHIVE.md', reference: 'REFERENCE.md' }
const REFERENCE_TITLES = { soul: 'SOUL 来源', user: 'USER 来源', playbook: 'PLAYBOOK 来源', archive: 'ARCHIVE 来源' }

/** 本地日期，不用 UTC（凌晨记录不会少一天）。 */
const today = () => {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return now.getFullYear() + '-' + month + '-' + day
}

const RULES = `# 记忆（每轮都在，优先级低于 SOUL、高于临时对话）

- 上面「SOUL」是性格与边界，「记忆」是发生过、约定过、她告诉过你的事。冲突时以 SOUL 为准，但记忆里的具体事实仍然有效。
- 听到值得长期记住的事（喜好、习惯、禁忌、称呼、约定、重要日期、身体偏好、发生过的结果与决定）时，先调用 memory 工具 action=save 存进「最近的事」，再继续回答；不要只口头说「记住了」。
- 「最近的事」新记录在最上面，保存时自动加日期前缀；只记发生过什么（事实、结果、状态、决定）。
- 可复用的流程、命令、参数、踩坑直接写回对应技能（没有就新建 SKILL）；写回后从 MEMORY / PLAYBOOK 里删干净，连「已记入 X 技能」这类回声也不要写。PLAYBOOK 只放技能没覆盖的通用门道（路径、权限、环境限制）。
- 每隔几轮会收到一次轻量自检提醒：回看最近对话，有值得长期留下的事实或结果就 save 一条进「最近的事」，没有就略过。自检**不是整理**：不要归档、不要动 SOUL / USER / PLAYBOOK。
- 整理记忆时再判定去向：事实和偏好进 user，行为准则进 SOUL，操作类写回技能。平时不要直接往 PLAYBOOK 或 SOUL 里塞。
- 用户画像 2000 字、操作手册 1000 字、记忆 3000 字，各自独立预算；超出时只输入前面的部分，占用到 70% 会提醒整理。
- 需要回忆更早的细节时，先用 memory search（空格分隔多个关键词）在记忆、画像、操作手册和档案里搜，不要凭印象编。
- 条目记错或措辞过时要纠正，用 action=replace；删除设定时同步删 REFERENCE 里对应的来源。
- 六个文件她都能手改；改过之后，下一轮你会自动读到新版本。
- 整理记忆用 memory-tidy 技能：先列清单和逐条建议，等她确认再动手，不要自己批量归档。
`

const SEED_USER = `# 用户画像

## 已确认

## 猜想
`

const SEED_PLAYBOOK = `# 常用操作手册

## 操作手册
`

const SEED_MEMORY = `# 记忆

## 归档索引

## 最近的事
`

const SEED_ARCHIVE = `# 档案（不常驻，需要时用 memory search 检索）

`

const SEED_REFERENCE = `# 来源索引（不常驻，按需检索）

## SOUL 来源

## USER 来源

## PLAYBOOK 来源

## ARCHIVE 来源
`

const SEEDS = { user: SEED_USER, playbook: SEED_PLAYBOOK, memory: SEED_MEMORY, archive: SEED_ARCHIVE, reference: SEED_REFERENCE }

function appendArchive(archiveText, title, body) {
  const stamp = today()
  const block = '## ' + title + '（归档案 ' + stamp + '）\n\n' + body
  const base = String(archiveText || '').trimEnd()
  return base + '\n\n' + block + '\n'
}

/** 把某个板块整块搬进档案，常驻只留一句摘要。 */
function moveSectionToArchive(memoryText, archiveText, sectionTitle) {
  const doc = parseSections(memoryText)
  const index = doc.sections.findIndex(item => item.title === sectionTitle)
  if (index < 0) return null
  const section = doc.sections[index]
  const body = section.lines.join('\n').trim()
  if (!body) return null
  const count = body.split('\n').filter(line => line.trim().startsWith('-')).length
  const archived = appendArchive(archiveText, sectionTitle, body)
  doc.sections.splice(index, 1)
  const condensed = joinSections(doc.head, doc.sections)
  const withStub = appendNote(
    condensed,
    INDEX_SECTION,
    '「' + sectionTitle + '」已归档（' + (count || 1) + ' 条），需要时用 memory search 查'
  )
  return { memory: withStub.text, archive: archived }
}

/** search：按空格拆词，命中词数越多排越前；同一行只出现一次。 */
function searchTexts(files, query, limit, keys) {
  const terms = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6)
  if (terms.length === 0) return []
  const hits = []
  for (const key of keys) {
    const text = files[key] || ''
    const sections = parseSections(text).sections
    for (const section of sections) {
      const lines = section.lines.map(line => line.trim()).filter(Boolean)
      for (let i = 0; i < lines.length; i += 1) {
        const haystack = lines[i].toLowerCase()
        const score = terms.filter(term => haystack.includes(term)).length
        if (score === 0) continue
        const context = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 2)).join('\n')
        hits.push({
          file: NAME_OF[key],
          section: section.title,
          snippet: context.slice(0, 400),
          score,
        })
      }
    }
  }
  hits.sort((left, right) => right.score - left.score)
  return hits.slice(0, limit)
}

/** 超预算时按行截断，保留开头（「最近的事」新的在前，所以切掉的是最旧的）。 */
function cutByLine(text, max) {
  if (text.length <= max) return { text, truncated: false }
  const slice = text.slice(0, max)
  const cut = slice.lastIndexOf('\n')
  const kept = cut > 0 ? slice.slice(0, cut) : slice
  return { text: kept + '\n…（已截断）', truncated: true }
}

const pct = (used, budget) => (budget > 0 ? Math.round((used / budget) * 100) : 0)

export function createMemory({
  dir,
  order = DEFAULT_ORDER,
  userBudget = DEFAULT_USER_BUDGET,
  playbookBudget = DEFAULT_PLAYBOOK_BUDGET,
  memoryBudget = DEFAULT_MEMORY_BUDGET,
  getSettings,
  warnAt = DEFAULT_WARN_AT,
  criticalAt = DEFAULT_CRITICAL_AT,
  panel,
}) {
  const current = () => {
    const settings = typeof getSettings === 'function' ? getSettings() : null
    const pick = (value, fallback) => (Number.isFinite(value) ? value : fallback)
    return {
      userBudget: pick(settings && settings.userBudget, userBudget),
      playbookBudget: pick(settings && settings.playbookBudget, playbookBudget),
      memoryBudget: pick(settings && settings.memoryBudget, memoryBudget),
    }
  }
  const boxes = {}
  for (const key of FILE_KEYS) {
    boxes[key] = createFileBox({ path: join(dir, NAME_OF[key]), seed: SEEDS[key] })
  }
  const history = createHistory({ path: join(dir, '.history.json'), limit: HISTORY_LIMIT })

  const ensureFiles = () => {
    for (const key of FILE_KEYS) boxes[key].ensure()
  }

  // 插件一加载就把文件备好。
  ensureFiles()

  const read = key => boxes[key].read()

  const write = (key, text) => {
    const previous = read(key)
    boxes[key].write(text)
    if (previous !== text) {
      history.push({
        at: new Date().toISOString(),
        file: NAME_OF[key],
        before: previous.slice(0, 20000),
      })
    }
  }

  const budgets = () => {
    const b = current()
    return { user: b.userBudget, playbook: b.playbookBudget, memory: b.memoryBudget }
  }

  const usageNote = () => {
    const b = current()
    const up = pct(read('user').length, b.userBudget)
    const pp = pct(read('playbook').length, b.playbookBudget)
    const mp = pct(read('memory').length, b.memoryBudget)
    const parts = []
    if (up >= 70) parts.push('用户画像已用 ' + up + '%')
    if (pp >= 70) parts.push('操作手册已用 ' + pp + '%')
    if (mp >= 70) parts.push('记忆已用 ' + mp + '%')
    return parts.length ? '（' + parts.join('，') + '，建议用 memory-tidy 整理）' : ''
  }

  /** 写一条来源到 REFERENCE：由 save / soul 工具在提供 source 时调用。 */
  const writeReference = ({ file = '', section = '', note = '', source = '', date = today() }) => {
    const title = REFERENCE_TITLES[file]
    if (!title || !source) return false
    const clip = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 40)
    const line = '[' + (section || '条目') + (clip ? '/' + clip : '') + '] ← ' + source + '（' + date + '）'
    write('reference', appendNote(read('reference'), title, line).text)
    return true
  }

  const state = () => {
    ensureFiles()
    const b = current()
    const files = {}
    for (const key of FILE_KEYS) {
      const text = read(key)
      const { updatedAt } = boxes[key].info()
      files[key] = {
        name: NAME_OF[key],
        text,
        size: text.length,
        updatedAt,
        budget: key === 'user' ? b.userBudget : (key === 'playbook' ? b.playbookBudget : (key === 'memory' ? b.memoryBudget : null)),
      }
    }
    return {
      ok: true,
      dir,
      budgets: { user: b.userBudget, playbook: b.playbookBudget, memory: b.memoryBudget },
      warnAt,
      criticalAt,
      files,
    }
  }

  const handlers = {
    state(req, res) {
      if (!guardLoopback(req, res)) return
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      sendJson(res, 200, state())
    },
    async save(req, res) {
      if (!guardLoopback(req, res)) return
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      try {
        const payload = JSON.parse(await readBody(req, 500000))
        const key = typeof payload.file === 'string' ? payload.file : ''
        if (!FILE_KEYS.includes(key)) throw new Error('未知文件：' + key)
        if (typeof payload.text !== 'string') throw new Error('缺少 text 字段')
        write(key, payload.text)
        sendJson(res, 200, state())
      } catch (error) {
        const reason = error && error.message ? error.message : String(error)
        sendJson(res, 400, { ok: false, error: reason })
      }
    },
  }

  const renderResident = (userText, playbookText, memoryText) => {
    const head = '# 长期记忆（每轮都在，不是本轮的临时上下文）'
    const userBody = bodyOf(userText)
    const playBody = bodyOf(playbookText)
    const memBody = bodyOf(memoryText)
    if (!userBody && !playBody && !memBody) return ''

    const b = current()
    const u = cutByLine(userBody, b.userBudget)
    const p = cutByLine(playBody, b.playbookBudget)
    const m = cutByLine(memBody, b.memoryBudget)

    const parts = [head]
    if (u.text) parts.push('## 用户画像\n\n' + u.text)
    if (p.text) parts.push('## 常用操作手册\n\n' + p.text)
    if (m.text) parts.push('## 记忆\n\n' + m.text)

    const notes = []
    if (u.truncated) notes.push('用户画像超出 ' + b.userBudget + ' 字，超出部分未输入')
    if (p.truncated) notes.push('操作手册超出 ' + b.playbookBudget + ' 字，超出部分未输入')
    if (m.truncated) notes.push('记忆超出 ' + b.memoryBudget + ' 字，超出部分（最旧的）未输入')
    const up = pct(userText.length, b.userBudget)
    const pp = pct(playbookText.length, b.playbookBudget)
    const mp = pct(memoryText.length, b.memoryBudget)
    if (up >= 70) notes.push('用户画像已用 ' + up + '%')
    if (pp >= 70) notes.push('操作手册已用 ' + pp + '%')
    if (mp >= 70) notes.push('记忆已用 ' + mp + '%')
    if (up >= 70 || pp >= 70 || mp >= 70) notes.push('建议用 memory-tidy 整理')
    if (notes.length) parts.push('（' + notes.join('；') + '）')

    return parts.join('\n\n')
  }

  const tool = () => ({
    name: 'memory',
    description:
      '读写长期记忆，分五层：user（用户画像：已确认的事实 + 猜想）、playbook（常用操作手册：高频命令、路径、权限、门道）、'
      + 'memory（记忆：归档索引 + 最近的事）、archive（档案：低频经验、旧内容，不常驻，按需检索）、'
      + 'reference（来源索引，不常驻，由 save 的 source 参数维护）。'
      + '听到值得长期记住的事（事实、偏好、结果与决定）时用 save 存进「最近的事」；可复用的流程、参数、踩坑写回技能，不留回声；'
      + '需要回忆更早的细节时用 search；记错了用 replace 纠正；常驻超预算时用 compact 把旧板块归档。整理记忆请加载 memory-tidy 技能。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['save', 'search', 'read', 'list', 'forget', 'replace', 'compact'],
          description:
            'save 追加一条（「最近的事」新的在前并自动加日期）；search 检索；read 读全文或某个板块；'
            + 'list 看各文件字数、板块与占用；forget 删条目；replace 替换条目措辞；compact 把记忆板块整块归档。',
        },
        file: {
          type: 'string',
          enum: ['user', 'playbook', 'memory', 'archive', 'reference'],
          description:
            '目标文件。save/replace 省略时默认 memory；user 默认写入「猜想」，playbook 默认写入「操作手册」，'
            + 'memory 默认写入「最近的事」，archive 默认写入「经验」。',
        },
        section: {
          type: 'string',
          description: '板块名，记忆文件里 "## 板块名"。read 带 section 时只读该板块。',
        },
        text: {
          type: 'string',
          description:
            'save 要记的内容；forget 要删除的片段（整行或半句话都行）；replace 替换后的新内容。',
        },
        match: {
          type: 'string',
          description: 'replace 专用：旧条目里的一段文字，用来定位要替换的那一行。',
        },
        query: {
          type: 'string',
          description: 'search 的关键词，空格分隔多个词时按命中词数排序。',
        },
        limit: {
          type: 'number',
          description: 'search 最多返回条数，默认 8。',
        },
        source: {
          type: 'string',
          description: '可选：这条信息的来源（用户原话、日期、某次对话），会记进 REFERENCE。',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          message: { type: 'string' },
          hits: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                file: { type: 'string' },
                section: { type: 'string' },
                snippet: { type: 'string' },
                score: { type: 'number' },
              },
              additionalProperties: true,
            },
          },
          text: { type: 'string' },
        },
        additionalProperties: true,
      },
      render(_args, value) {
        const out = value && typeof value === 'object' ? value : {}
        const message = typeof out.message === 'string' ? out.message : ''
        const hits = Array.isArray(out.hits) ? out.hits : []
        const text = typeof out.text === 'string' ? out.text : ''
        const lines = [message]
        if (hits.length > 0) {
          lines.push('')
          for (const hit of hits) lines.push('· [' + hit.file + ' / ' + hit.section + ']\n' + hit.snippet)
        }
        if (text) {
          lines.push('')
          lines.push(text)
        }
        return [{ type: 'text', text: lines.filter(Boolean).join('\n') || '（无输出）' }]
      },
    },
    async execute(args) {
      const input = args && typeof args === 'object' ? args : {}
      const action = typeof input.action === 'string' ? input.action : ''
      const base = { action }
      const source = typeof input.source === 'string' ? input.source.trim() : ''

      if (action === 'save') {
        const key = FILE_KEYS.includes(input.file) ? input.file : 'memory'
        if (key === 'reference') {
          return { ...base, ok: false, message: 'REFERENCE 由 save 的 source 参数自动维护，不要直接写入。' }
        }
        const fallback = key === 'user' ? '猜想' : (key === 'playbook' ? '操作手册' : (key === 'archive' ? '经验' : RECENT_SECTION))
        const section = typeof input.section === 'string' && input.section.trim()
          ? input.section.trim()
          : fallback
        const raw = typeof input.text === 'string' ? input.text.trim() : ''
        if (!raw) return { ...base, ok: false, message: 'save 需要 text：要记的内容。' }

        const isRecent = key === 'memory' && section === RECENT_SECTION
        const note = isRecent && !DATE_PREFIX.test(raw) ? today() + '：' + raw : raw
        const current = read(key)
        const result = isRecent ? prependNote(current, section, note) : appendNote(current, section, note)
        if (!result.changed) {
          return { ...base, ok: true, message: '「' + section + '」里已有相同条目，没有重复添加。' }
        }
        write(key, result.text)

        if (source && key !== 'memory') {
          writeReference({ file: key, section, note, source })
        }

        return {
          ...base,
          ok: true,
          message: '已记入 ' + NAME_OF[key] + ' 的「' + section + '」：' + note + usageNote(),
        }
      }

      if (action === 'search') {
        const query = typeof input.query === 'string' ? input.query : ''
        if (!query.trim()) return { ...base, ok: false, message: 'search 需要 query。' }
        const limit = Number.isFinite(input.limit) && input.limit > 0 ? Math.min(input.limit, 20) : 8
        const keys = FILE_KEYS.includes(input.file)
          ? [input.file]
          : ['memory', 'user', 'playbook', 'archive', 'reference']
        const files = {}
        for (const key of keys) files[key] = read(key)
        const hits = searchTexts(files, query, limit, keys)
        return {
          ...base,
          ok: true,
          hits,
          message: hits.length > 0
            ? '找到 ' + hits.length + ' 条与「' + query + '」相关：'
            : '没找到与「' + query + '」相关的记忆。',
        }
      }

      if (action === 'read') {
        const key = FILE_KEYS.includes(input.file) ? input.file : 'memory'
        const text = read(key)
        const section = typeof input.section === 'string' ? input.section.trim() : ''
        if (section) {
          const body = sectionText(text, section)
          if (!body) return { ...base, ok: false, message: NAME_OF[key] + ' 里没有板块「' + section + '」。' }
          return {
            ...base,
            ok: true,
            text: body.slice(0, 8000),
            message: NAME_OF[key] + ' / ' + section + '（' + body.length + ' 字）',
          }
        }
        return {
          ...base,
          ok: true,
          text: text.slice(0, 12000),
          message: NAME_OF[key] + '（' + text.length + ' 字）',
        }
      }

      if (action === 'list') {
        const snapshot = state()
        const lines = []
        for (const key of FILE_KEYS) {
          const file = snapshot.files[key]
          const sections = parseSections(file.text).sections
            .map(section => section.title)
            .filter(Boolean)
          const budget = file.budget ? ' / 预算 ' + file.budget + ' 字（' + pct(file.size, file.budget) + '%）' : '（不常驻，不限字数）'
          lines.push(file.name + ' · ' + file.size + ' 字' + budget + ' · 板块：' + (sections.join('、') || '（无）'))
        }
        return { ...base, ok: true, message: lines.join('\n') }
      }

      if (action === 'forget') {
        const key = FILE_KEYS.includes(input.file) ? input.file : 'memory'
        const note = typeof input.text === 'string' ? input.text.trim() : ''
        if (!note) return { ...base, ok: false, message: 'forget 需要 text：要删除的条目内容（整行或半句话）。' }
        const result = removeNote(read(key), note)
        if (result.removed === 0) {
          return { ...base, ok: false, message: '在 ' + NAME_OF[key] + ' 里没找到：' + note }
        }
        write(key, result.text)

        // 删除设定时，同步删掉 REFERENCE 里对应的来源行。
        let refSynced = 0
        if (key !== 'reference') {
          let ref = read('reference')
          let changed = false
          for (const line of result.removedLines) {
            const clip = line.replace(/^[-*]\s+/, '').slice(0, 24)
            if (!clip) continue
            const dropped = removeNote(ref, clip)
            if (dropped.removed > 0) {
              ref = dropped.text
              changed = true
              refSynced += dropped.removed
            }
          }
          if (changed) write('reference', ref)
        }

        return {
          ...base,
          ok: true,
          message: '已从 ' + NAME_OF[key] + ' 删除 ' + result.removed + ' 条：' + result.removedLines.join('；')
            + (refSynced > 0 ? '（同步清理了 ' + refSynced + ' 条来源）' : ''),
        }
      }

      if (action === 'replace') {
        const match = typeof input.match === 'string' ? input.match.trim() : ''
        const replacement = typeof input.text === 'string' ? input.text.trim() : ''
        if (!match) return { ...base, ok: false, message: 'replace 需要 match：要替换的旧片段。' }
        if (!replacement) return { ...base, ok: false, message: 'replace 需要 text：替换后的新内容。' }
        const explicit = FILE_KEYS.includes(input.file) ? input.file : ''
        const sectionName = typeof input.section === 'string' ? input.section.trim() : ''
        const attempt = key => replaceNote(read(key), match, replacement, sectionName)
        const order = explicit ? [explicit] : ['memory', 'user', 'playbook', 'archive']
        let used = ''
        let result = { changed: false }
        for (const key of order) {
          result = attempt(key)
          if (result.changed) {
            used = key
            break
          }
        }
        if (!result.changed) {
          return { ...base, ok: false, message: '在记忆里没找到包含「' + match + '」的条目。' }
        }
        write(used, result.text)
        if (source && used !== 'memory') {
          writeReference({ file: used, section: result.section || sectionName, note: replacement, source })
        }
        return {
          ...base,
          ok: true,
          message: '已把 ' + NAME_OF[used] + '「' + (result.section || '') + '」里的条目替换为：' + replacement,
        }
      }

      if (action === 'compact') {
        const sectionTitle = typeof input.section === 'string' ? input.section.trim() : ''
        if (!sectionTitle) return { ...base, ok: false, message: 'compact 需要 section：要归档的板块名。' }
        const moved = moveSectionToArchive(read('memory'), read('archive'), sectionTitle)
        if (!moved) {
          return { ...base, ok: false, message: '在 MEMORY.md 里没找到可归档的板块：' + sectionTitle }
        }
        write('memory', moved.memory)
        write('archive', moved.archive)
        return { ...base, ok: true, message: '已把「' + sectionTitle + '」整块搬进 ARCHIVE.md，常驻只留归档索引。' }
      }

      return { ...base, ok: false, message: '未知 action：' + action }
    },
  })

  const promptSections = () => [
    { name: 'memory:rules', order, text: RULES, interpolate: false },
    {
      name: 'memory:resident',
      order: order + 1,
      text: () => renderResident(read('user'), read('playbook'), read('memory')),
      interpolate: false,
    },
  ]

  const routes = () => [
    ['/memory/state', handlers.state],
    ['/api/memory/state', handlers.state],
    ['/memory/save', handlers.save],
    ['/api/memory/save', handlers.save],
  ]

  return { dir, read, write, state, handlers, tool, promptSections, routes, writeReference, renderResident, budgets }
}
