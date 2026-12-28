/**
 * Markdown 板块工具 —— 五个文件共用。
 *
 * 约定：一个文件 = 开头说明 + 若干 "## 板块名" 板块，板块正文是行数组。
 * 写回时统一空行、去掉行尾空白，板块顺序与板块内的行序保持不变。
 */

const HEADING = /^##[ \t]+(.+?)[ \t]*$/
const BULLET = /^[-*]\s+/

export function stripComments(text) {
  return String(text || '').replace(/<!--[\s\S]*?-->/g, '')
}

export function parseSections(text) {
  const lines = stripComments(text).replace(/\r\n/g, '\n').split('\n')
  const head = []
  const sections = []
  let current = null
  for (const line of lines) {
    const match = HEADING.exec(line)
    if (match) {
      current = { title: match[1], lines: [] }
      sections.push(current)
    } else if (current) {
      current.lines.push(line)
    } else {
      head.push(line)
    }
  }
  return { head, sections }
}

export function joinSections(head, sections) {
  const parts = []
  const preamble = head.join('\n').trim()
  if (preamble) parts.push(preamble)
  for (const section of sections) {
    parts.push('## ' + section.title)
    const body = section.lines.join('\n').trim()
    if (body) parts.push(body)
  }
  return parts.join('\n\n') + '\n'
}

/** 提取正文：去掉 HTML 注释与一级标题，保留板块结构。 */
export function bodyOf(text) {
  const { head, sections } = parseSections(text)
  const parts = []
  const preamble = head.filter(line => !/^#[ \t]+/.test(line)).join('\n').trim()
  if (preamble) parts.push(preamble)
  for (const section of sections) {
    const body = section.lines.join('\n').trim()
    if (body) parts.push('## ' + section.title + '\n\n' + body)
  }
  return parts.join('\n\n').trim()
}

export function sectionTitles(text) {
  return parseSections(text).sections.map(section => section.title)
}

/** 某个板块的正文（不含标题），不存在返回空串。 */
export function sectionText(text, title) {
  const section = parseSections(text).sections.find(item => item.title === title)
  return section ? section.lines.join('\n').trim() : ''
}

/** 整块写入 / 清空某个板块（保留标题）。 */
export function setSection(text, title, content) {
  const doc = parseSections(text)
  const body = String(content || '').replace(/\r\n/g, '\n').trim()
  const index = doc.sections.findIndex(section => section.title === title)
  const lines = body ? body.split('\n') : []
  if (index >= 0) doc.sections[index].lines = lines
  else doc.sections.push({ title, lines })
  return joinSections(doc.head, doc.sections)
}

/** 往板块末尾追加一条 "- xxx"；已存在同样条目时不重复添加。 */
export function appendNote(text, section, note) {
  const doc = parseSections(text)
  const line = '- ' + note
  const index = doc.sections.findIndex(item => item.title === section)
  if (index < 0) {
    doc.sections.push({ title: section, lines: [line] })
    return { text: joinSections(doc.head, doc.sections), changed: true }
  }
  const lines = doc.sections[index].lines.slice()
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
  if (lines.some(existing => existing.trim() === line)) {
    return { text: joinSections(doc.head, doc.sections), changed: false }
  }
  lines.push(line)
  doc.sections[index].lines = lines
  return { text: joinSections(doc.head, doc.sections), changed: true }
}

/** 往板块开头插一条 "- xxx"（新的在前）；已存在同样条目时不重复添加。 */
export function prependNote(text, section, note) {
  const doc = parseSections(text)
  const line = '- ' + note
  const index = doc.sections.findIndex(item => item.title === section)
  if (index < 0) {
    doc.sections.push({ title: section, lines: [line] })
    return { text: joinSections(doc.head, doc.sections), changed: true }
  }
  const lines = doc.sections[index].lines.slice()
  if (lines.some(existing => existing.trim() === line)) {
    return { text: joinSections(doc.head, doc.sections), changed: false }
  }
  let at = lines.findIndex(item => item.trim() !== '')
  if (at < 0) at = lines.length
  lines.splice(at, 0, line)
  doc.sections[index].lines = lines
  return { text: joinSections(doc.head, doc.sections), changed: true }
}

/** 列表行去掉 "- " / "* " 前缀，用来做模糊比较。 */
export function bulletBody(line) {
  return String(line || '').trim().replace(BULLET, '')
}

/**
 * 删除条目：先比整行（带不带列表前缀都认），再退一步比「列表正文包含关键词」，
 * 所以传半句话也能删。返回删掉的行数与被删的原文。
 */
export function removeNote(text, needle, section = '') {
  const doc = parseSections(text)
  const target = String(needle || '').trim()
  const targets = section
    ? doc.sections.filter(item => item.title === section)
    : doc.sections
  let removed = 0
  const removedLines = []
  for (const item of targets) {
    const kept = []
    for (const line of item.lines) {
      const trimmed = line.trim()
      const exact = trimmed === target || trimmed === '- ' + target || trimmed === '* ' + target
      const loose = target.length > 0 && bulletBody(trimmed).includes(target)
      if (exact || loose) {
        removed += 1
        removedLines.push(trimmed)
      } else {
        kept.push(line)
      }
    }
    item.lines = kept
  }
  return { text: joinSections(doc.head, doc.sections), removed, removedLines }
}

/**
 * 把第一个「列表正文包含 match」的条目整行换成 "- replacement"。
 */
export function replaceNote(text, match, replacement, section = '') {
  const doc = parseSections(text)
  const target = String(match || '').trim()
  const line = '- ' + String(replacement || '').trim()
  if (!target) return { text: String(text || ''), changed: false, section: '' }
  const targets = section
    ? doc.sections.filter(item => item.title === section)
    : doc.sections
  for (const item of targets) {
    const index = item.lines.findIndex(existing => {
      const trimmed = existing.trim()
      if (!trimmed) return false
      return bulletBody(trimmed).includes(target)
    })
    if (index >= 0) {
      item.lines[index] = line
      return { text: joinSections(doc.head, doc.sections), changed: true, section: item.title }
    }
  }
  return { text: String(text || ''), changed: false, section: '' }
}
