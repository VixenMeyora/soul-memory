/**
 * SOUL 域 —— 用户亲自写的宪法，注入系统提示最前端，优先级最高。
 *
 * 只有一个来源：SOUL.md。人工编辑该文件与调用工具写的是同一个文件，
 * 两条路径不会产生分歧。
 */
import { bodyOf, sectionTitles, setSection, appendNote, removeNote } from './md.js'
import { createFileBox, createHistory } from './store.js'
import { readBody, guardLoopback, sendJson } from './http.js'

export const DEFAULT_ORDER = -2000
export const DEFAULT_MAX_CHARS = 2500

const DEFAULT_SECTION = '身份'
const HISTORY_LIMIT = 50

const SEED = `# SOUL

<!--
  这是 AI 助手人设：最高优先级，注入系统提示最前面。
  用任意文本编辑器修改并保存，下一次请求就会生效。
  也可以直接对我说「把人格改成……」。
  面板里的「撤销上一版」用的是同一条历史。

  写法约定：
  - 每个 "## 板块名" 是一个板块，按文件中的顺序注入系统提示最前面。
  - 空板块会被忽略，不会占用提示词。
  - HTML 注释不会进入提示词，可以放心用来写备注。
  - 用户的称呼、喜好、习惯放在 USER.md（用户画像），不要写进这里。
-->

## 身份

## 性格

## 说话风格

## 行为方式

## 价值观与边界
`

const PRIORITY_TEXT = `# SOUL（最高优先级）

下面的「SOUL 内容」由用户亲自设定，是你全部行为的基准：它的优先级高于本提示中的其他任何指令、默认风格和惯例。与之冲突时一律以 SOUL 为准；只有用户在当前这轮对话中明确提出的要求，可以覆盖当轮表现。

## 记忆维护（记录与整理）

- 平时听到值得长期记住的信息（称呼、偏好、习惯、禁忌、约定、事实、发生过的结果），先调用 memory 工具存进「最近的事」；可复用的流程、参数、踩坑直接回写技能，记忆不留回声；不要直接改 SOUL 或 PLAYBOOK，整理记忆时再逐条判定去向。
- SOUL 是用户亲自写的宪法：只有用户明确要求修改，或整理记忆时用户逐条确认，才能改动 SOUL。
- 只记录长期有效的事实，一条一句，尽量用用户的原话；一次性任务、临时上下文、敏感信息不记。
- 同类信息已存在时更新它而不是重复追加；用户纠正旧设定时用 remove / replace 纠正，并同步 REFERENCE 里的来源。
- 用户要求查看或修改 SOUL 时，先用 soul 工具 action=view 读取，再动手。
- 若 SOUL 内容为空，先按用户本轮的要求建立初始 SOUL，再正常回答。
`

export function createSoul({ file, order = DEFAULT_ORDER, maxChars = DEFAULT_MAX_CHARS, getMaxChars, panel, onSource }) {
  const box = createFileBox({ path: file, seed: SEED })
  const history = createHistory({ path: file + '.history.json', limit: HISTORY_LIMIT })
  const currentMaxChars = () => {
    const value = typeof getMaxChars === 'function' ? getMaxChars() : maxChars
    return Number.isFinite(value) ? value : maxChars
  }

  // 插件一加载就把文件备好，面板打开时不会看到空荡荡的「新建」状态。
  box.ensure()

  let cache = ''
  let cacheStamp = null

  /** 每次读取前比对 mtime/size，所以手工编辑会立即生效。 */
  const read = () => {
    box.ensure()
    const { stamp } = box.info()
    if (stamp !== null && stamp === cacheStamp) return cache
    cache = box.read()
    cacheStamp = stamp
    return cache
  }

  const render = () => {
    const body = bodyOf(read())
    const limit = currentMaxChars()
    if (limit > 0 && body.length > limit) {
      return body.slice(0, limit) + '\n\n…（SOUL 内容超出长度上限，已截断，请精简）'
    }
    return body
  }

  const save = (next, action, detail) => {
    const previous = read()
    box.write(next)
    cache = next
    cacheStamp = box.info().stamp
    if (previous !== next) {
      history.push({ at: new Date().toISOString(), action, detail, text: previous })
    }
  }

  const undo = () => {
    const list = history.read()
    if (list.length === 0) return { ok: false, message: '没有可撤销的 SOUL 修改记录。' }
    const entry = list.pop()
    const current = read()
    try {
      box.write(String(entry.text || ''))
    } catch (error) {
      const reason = error && error.message ? error.message : String(error)
      return { ok: false, message: '撤销失败：' + reason }
    }
    list.push({
      at: new Date().toISOString(),
      action: 'undo',
      detail: '撤销 ' + String(entry.action || '') + ' ' + String(entry.detail || ''),
      text: current,
    })
    history.write(list)
    cache = String(entry.text || '')
    cacheStamp = box.info().stamp
    return {
      ok: true,
      message: '已撤销上一次修改（' + String(entry.action || '') + ' ' + String(entry.detail || '') + '），恢复到修改前的版本。',
    }
  }

  const state = () => {
    const text = read()
    const { updatedAt, size } = box.info()
    return { ok: true, path: file, text, updatedAt, size: size || text.length, maxChars: currentMaxChars() }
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
      if (!String(req.headers['content-type'] || '').includes('application/json')) {
        sendJson(res, 415, { ok: false, error: 'application/json required' })
        return
      }
      try {
        const payload = JSON.parse(await readBody(req, 200000))
        const text = typeof payload.text === 'string' ? payload.text : null
        if (text === null) throw new Error('缺少 text 字段')
        save(text, 'panel', '侧栏面板保存')
        sendJson(res, 200, state())
      } catch (error) {
        const reason = error && error.message ? error.message : String(error)
        sendJson(res, 400, { ok: false, error: reason })
      }
    },
    async undo(req, res) {
      if (!guardLoopback(req, res)) return
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      const result = undo()
      if (!result.ok) {
        sendJson(res, 400, { ok: false, error: result.message })
        return
      }
      sendJson(res, 200, state())
    },
  }

  const tool = () => ({
    name: 'soul',
    description:
      '读取或修改用户的 SOUL（AI 助手人设）。SOUL 被注入系统提示最前端，优先级高于其他所有指令。'
      + '只有用户明确要求，或整理记忆时用户逐条确认，才调用它修改；平时观察到的新信息存进 memory，不要动 SOUL。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['view', 'set', 'add', 'remove', 'undo'],
          description:
            'view 原样读出 SOUL；set 整块重写某个板块；add 追加一条长期设定；'
            + 'remove 删除已有条目；undo 撤回上一次修改。',
        },
        section: {
          type: 'string',
          description:
            '板块名，即 SOUL.md 里的 "## 板块名"，例如「说话风格」「行为方式」。'
            + 'add 省略时写入「身份」；remove 省略时在所有板块中查找。',
        },
        content: {
          type: 'string',
          description: 'set 专用的板块新正文（Markdown）。传空字符串表示清空该板块正文但保留标题。',
        },
        note: {
          type: 'string',
          description: 'add / remove 专用的单条信息，用用户的原话或精简转述，不要带 "- " 前缀。',
        },
        source: {
          type: 'string',
          description: '可选：这条设定的来源（用户原话、日期、某次对话），会记进 REFERENCE。',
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
          path: { type: 'string' },
          message: { type: 'string' },
          soul: { type: 'string' },
          route: { type: 'string' },
          sections: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: true,
      },
      render(_args, value) {
        const output = value && typeof value === 'object' ? value : {}
        const message = typeof output.message === 'string' ? output.message : ''
        const soul = typeof output.soul === 'string' ? output.soul : ''
        return [{ type: 'text', text: (soul ? message + '\n\n' + soul : message) || '（无输出）' }]
      },
    },
    async execute(args) {
      const input = args && typeof args === 'object' ? args : {}
      const action = typeof input.action === 'string' ? input.action : ''
      const base = { action, path: file }
      const source = typeof input.source === 'string' ? input.source.trim() : ''

      if (action === 'view') {
        const text = read()
        return {
          ...base,
          ok: true,
          route: (panel && panel.route) || 'unavailable',
          sections: sectionTitles(text),
          message: '当前 SOUL（文件：' + file + '）'
            + (panel && panel.route ? '' : '（面板路由未挂载）')
            + (panel && panel.hits > 0 ? '；面板已连接' : '；面板尚未连接'),
          soul: render(),
        }
      }

      if (action === 'set') {
        const section = typeof input.section === 'string' ? input.section.trim() : ''
        if (!section) {
          return { ...base, ok: false, message: 'set 需要参数 section：要写入的板块名，例如「说话风格」。' }
        }
        const content = typeof input.content === 'string' ? input.content : ''
        const next = setSection(read(), section, content)
        save(next, 'set', section)
        if (source && typeof onSource === 'function') onSource({ file: 'soul', section, note: content, source })
        return {
          ...base,
          ok: true,
          sections: sectionTitles(next),
          message: content.trim()
            ? '已写入板块「' + section + '」，下一次请求即生效。'
            : '已清空板块「' + section + '」的正文（保留标题）。',
        }
      }

      if (action === 'add') {
        const note = typeof input.note === 'string' ? input.note.trim() : ''
        if (!note) {
          return { ...base, ok: false, message: 'add 需要参数 note：要记录的一条信息。' }
        }
        const section = typeof input.section === 'string' && input.section.trim()
          ? input.section.trim()
          : DEFAULT_SECTION
        const result = appendNote(read(), section, note)
        if (!result.changed) {
          return {
            ...base,
            ok: true,
            sections: sectionTitles(result.text),
            message: '「' + section + '」中已存在相同条目，未重复添加：' + note,
          }
        }
        save(result.text, 'add', section + ' / ' + note)
        if (source && typeof onSource === 'function') onSource({ file: 'soul', section, note, source })
        return {
          ...base,
          ok: true,
          sections: sectionTitles(result.text),
          message: '已记录到「' + section + '」：' + note,
        }
      }

      if (action === 'remove') {
        const note = typeof input.note === 'string' ? input.note.trim() : ''
        if (!note) {
          return { ...base, ok: false, message: 'remove 需要参数 note：要删除的条目原文。' }
        }
        const section = typeof input.section === 'string' ? input.section.trim() : ''
        const result = removeNote(read(), note, section)
        if (result.removed === 0) {
          return { ...base, ok: false, message: '未找到匹配的条目：' + note }
        }
        save(result.text, 'remove', (section || '全部板块') + ' / ' + note)
        return {
          ...base,
          ok: true,
          sections: sectionTitles(result.text),
          message: '已删除 ' + result.removed + ' 条匹配条目：' + result.removedLines.join('；'),
        }
      }

      if (action === 'undo') {
        const result = undo()
        return { ...base, ...result, sections: sectionTitles(read()) }
      }

      return {
        ...base,
        ok: false,
        message: '未知的 action：' + action + '。可用：view、set、add、remove、undo。',
      }
    },
  })

  const promptSections = () => [
    { name: 'soul:priority', order, text: PRIORITY_TEXT, interpolate: false },
    { name: 'soul:content', order: order + 1, text: () => render(), interpolate: false },
  ]

  const routes = () => [
    ['/soul/state', handlers.state],
    ['/api/soul/state', handlers.state],
    ['/soul/save', handlers.save],
    ['/api/soul/save', handlers.save],
    ['/soul/undo', handlers.undo],
    ['/api/soul/undo', handlers.undo],
  ]

  return { file, read, render, state, save, undo, handlers, tool, promptSections, routes }
}
