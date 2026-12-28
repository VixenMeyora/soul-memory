/**
 * 持久化层 —— 五个文件共用。
 *
 * 文件盒：一个 Markdown 文件。不存在时按种子创建，读时自动补建。
 * 历史：一个 JSON 数组文件，可读可整块写回，超长自动只留最近 N 条。
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function createFileBox({ path, seed }) {
  const ensure = () => {
    try {
      if (existsSync(path)) return
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, seed || '', 'utf8')
    } catch (error) {
      console.error('[soul-memory] 无法创建文件 ' + path, error)
    }
  }

  const read = () => {
    ensure()
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return ''
    }
  }

  const write = text => {
    ensure()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, String(text || ''), 'utf8')
  }

  /** updatedAt 给面板看，stamp 用来判断文件是否被人手改过。 */
  const info = () => {
    try {
      const stat = statSync(path)
      return {
        updatedAt: new Date(stat.mtimeMs).toISOString(),
        size: stat.size,
        stamp: String(stat.mtimeMs) + ':' + String(stat.size),
      }
    } catch {
      return { updatedAt: null, size: 0, stamp: null }
    }
  }

  return { path, ensure, read, write, info }
}

export function createHistory({ path, limit = 100 }) {
  const read = () => {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  const write = list => {
    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify(list.slice(-limit), null, 2), 'utf8')
    } catch (error) {
      console.error('[soul-memory] 无法写入历史 ' + path, error)
    }
  }

  const push = entry => {
    const list = read()
    list.push(entry)
    write(list)
  }

  return { read, write, push }
}
