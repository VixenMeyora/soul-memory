/**
 * 运行时设置 —— 存在数据目录的 settings.json，与插件默认值（cordis.patch.yml）分离。
 *
 * 面板「设置」页签改的就是这里。文件不存在或某项无效时回落到默认值，
 * 不影响插件启动；保存时逐项校验并整体写回。
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const DEFAULT_SELF_CHECK_EVERY = 10

/** 每项的取值约束：整数，闭区间。0 在自检间隔与 SOUL 上限上有特殊含义（关闭 / 不限制）。 */
export const SETTING_LIMITS = {
  selfCheckEvery: { min: 0, max: 1000, label: '自检间隔（轮）' },
  soulMaxChars: { min: 0, max: 100000, label: 'SOUL 注入字数' },
  userBudget: { min: 100, max: 100000, label: '用户画像注入字数' },
  playbookBudget: { min: 100, max: 100000, label: '操作手册注入字数' },
  memoryBudget: { min: 100, max: 100000, label: '记忆注入字数' },
}

export const SETTING_FIELDS = Object.keys(SETTING_LIMITS)

function spec(field) {
  return SETTING_LIMITS[field]
}

/** 校验一项并返回整数；不合法时抛错，错误信息带中文标签。 */
export function checkSetting(field, raw) {
  const info = spec(field)
  if (!info) throw new Error('未知设置项：' + field)
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (!Number.isInteger(num) || num < info.min || num > info.max) {
    throw new Error(info.label + ' 需要 ' + info.min + '~' + info.max + ' 的整数')
  }
  return num
}

export function createSettings({ dir, defaults = {} }) {
  const file = join(dir, 'settings.json')
  const base = {}
  for (const field of SETTING_FIELDS) {
    const fallback = Number.isInteger(defaults[field]) ? defaults[field] : 0
    base[field] = fallback
  }
  if (defaults.selfCheckEvery === undefined || !Number.isInteger(defaults.selfCheckEvery)) {
    base.selfCheckEvery = DEFAULT_SELF_CHECK_EVERY
  }

  let values = { ...base }
  let stamp = null

  const reloadIfChanged = () => {
    let next = null
    try {
      next = statSync(file)
    } catch {
      next = null
    }
    const now = next ? String(next.mtimeMs) + ':' + String(next.size) : ''
    if (now === stamp) return
    stamp = now
    if (!next) {
      values = { ...base }
      return
    }
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      const merged = { ...base }
      if (raw && typeof raw === 'object') {
        for (const field of SETTING_FIELDS) {
          if (!(field in raw)) continue
          try {
            merged[field] = checkSetting(field, raw[field])
          } catch {
            /* 单项无效：保留默认值 */
          }
        }
      }
      values = merged
    } catch (error) {
      console.error('[soul-memory] settings.json 读取失败，使用默认值', error)
      values = { ...base }
    }
  }

  const read = () => {
    reloadIfChanged()
    return { ...values }
  }

  const update = patch => {
    reloadIfChanged()
    const next = { ...values }
    const input = patch && typeof patch === 'object' ? patch : {}
    for (const field of SETTING_FIELDS) {
      if (!(field in input)) continue
      next[field] = checkSetting(field, input[field])
    }
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, JSON.stringify(next, null, 2) + '\n', 'utf8')
    values = next
    try {
      const st = statSync(file)
      stamp = String(st.mtimeMs) + ':' + String(st.size)
    } catch {
      stamp = null
    }
    return { ...values }
  }

  const reset = () => {
    values = { ...base }
    try {
      if (existsSync(file)) {
        mkdirSync(dir, { recursive: true })
        writeFileSync(file, JSON.stringify(values, null, 2) + '\n', 'utf8')
        const st = statSync(file)
        stamp = String(st.mtimeMs) + ':' + String(st.size)
      }
    } catch (error) {
      console.error('[soul-memory] settings.json 重置失败', error)
    }
    return read()
  }

  return { file, read, update, reset, defaults: { ...base }, limits: SETTING_LIMITS }
}
