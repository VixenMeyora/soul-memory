/**
 * 本地测试：不启动 DSH，用临时目录跑完两个域的主要动作。
 *
 *   node test-local.mjs
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSoul } from './soul.js'
import { createMemory } from './memory.js'
import { createSettings } from './settings.js'
import { apply } from './index.js'

let passed = 0
let failed = 0

const assert = (cond, label) => {
  if (cond) {
    passed += 1
    console.log('  ✓ ' + label)
  } else {
    failed += 1
    console.error('  ✗ ' + label)
  }
}

const tempDir = prefix => mkdtempSync(join(tmpdir(), prefix))

const section = (text, title) => {
  const match = new RegExp('## ' + title + '[^\\n]*\\n([\\s\\S]*?)(?=\\n## |$)').exec(text)
  return match ? match[1].trim() : ''
}

console.log('\n[soul]')
{
  const dir = tempDir('sm-soul-')
  const soul = createSoul({ file: join(dir, 'SOUL.md'), maxChars: 2500 })
  const add = await soul.tool().execute({ action: 'add', section: '行为方式', note: '做事先和用户确认方案，再执行。' })
  assert(add.ok, 'soul add 成功')
  assert(soul.read().includes('确认方案'), 'soul 写入了条目')
  const view = await soul.tool().execute({ action: 'view' })
  assert(view.soul.includes('确认方案'), 'soul view 能读到')
  const undo = await soul.tool().execute({ action: 'undo' })
  assert(undo.ok && !soul.read().includes('确认方案'), 'soul undo 回退')
}

console.log('\n[memory]')
{
  const dir = tempDir('sm-mem-')
  const memory = createMemory({ dir, userBudget: 2000, memoryBudget: 3000 })
  const tool = memory.tool()

  const first = await tool.execute({ action: 'save', text: '第一条记录' })
  const second = await tool.execute({ action: 'save', text: '第二条记录' })
  assert(first.ok && second.ok, 'save 成功')
  const recent = section(memory.read('memory'), '最近的事')
  const lines = recent.split('\n').filter(Boolean)
  assert(lines[0].includes('第二条记录') && lines[1].includes('第一条记录'), '最近的事新的在前（prepend）')
  assert(/^-\s+\d{4}-\d{2}-\d{2}[：:]/.test(lines[0]), '最近的事带日期前缀')

  const userSave = await tool.execute({
    action: 'save',
    file: 'user',
    text: '用户被称呼为「小狐」',
    source: '原话「叫我小狐」',
  })
  assert(userSave.ok, 'user save 成功')
  assert(section(memory.read('user'), '猜想').includes('小狐'), 'user 默认写入「猜想」')
  assert(memory.read('reference').includes('USER 来源') && memory.read('reference').includes('叫我小狐'), 'source 写进 REFERENCE')

  const forget = await tool.execute({ action: 'forget', file: 'user', text: '称呼为「小狐」' })
  assert(forget.ok, 'forget 成功')
  assert(!memory.read('user').includes('小狐'), 'forget 删掉了条目')
  assert(!memory.read('reference').includes('小狐'), 'forget 同步清理了 REFERENCE')

  const search = await tool.execute({ action: 'search', query: '记录' })
  assert(search.ok && search.hits.length > 0, 'search 命中')
  const readSection = await tool.execute({ action: 'read', file: 'memory', section: '最近的事' })
  assert(readSection.ok && readSection.text.includes('第一条记录'), 'read 按板块读取')

  const playSave = await tool.execute({ action: 'save', file: 'playbook', text: 'pwsh 报错走 danger-full-access' })
  assert(playSave.ok && section(memory.read('playbook'), '操作手册').includes('danger-full-access'), 'playbook 默认写入「操作手册」')

  const list = await tool.execute({ action: 'list' })
  assert(list.message.includes('USER.md') && list.message.includes('PLAYBOOK.md') && list.message.includes('REFERENCE.md'), 'list 列出六份文件')
}

console.log('\n[budget]')
{
  const dir = tempDir('sm-budget-')
  const memory = createMemory({ dir, userBudget: 60, memoryBudget: 60 })

  const userText = '# 用户画像\n\n## 已确认\n\n- ' + '很长的画像内容'.repeat(10) + '\n'
  writeFileSync(join(dir, 'USER.md'), userText)
  const memText = '# 记忆\n\n## 最近的事\n\n- ' + '很长的记忆内容'.repeat(10) + '\n'
  writeFileSync(join(dir, 'MEMORY.md'), memText)

  const rendered = memory.renderResident(
    readFileSync(join(dir, 'USER.md'), 'utf8'),
    readFileSync(join(dir, 'PLAYBOOK.md'), 'utf8'),
    readFileSync(join(dir, 'MEMORY.md'), 'utf8')
  )
  assert(rendered.includes('已截断'), '超预算时截断')
  assert(rendered.includes('用户画像已用') || rendered.includes('记忆已用'), '70% 提醒出现在常驻提示里')

  const dir2 = tempDir('sm-budget2-')
  const memory2 = createMemory({ dir: dir2, userBudget: 40, memoryBudget: 3000 })
  writeFileSync(join(dir2, 'USER.md'), '# 用户画像\n\n## 已确认\n\n- ' + '很长'.repeat(20) + '\n')
  const save = await memory2.tool().execute({ action: 'save', text: '测试' })
  assert(save.message.includes('用户画像已用') || save.message.includes('记忆已用'), 'save 返回里带占用提醒')
}

console.log('\n[migration]')
{
  const home = tempDir('sm-home-')
  mkdirSync(join(home, 'persona'), { recursive: true })
  mkdirSync(join(home, 'memory'), { recursive: true })

  writeFileSync(join(home, 'persona', 'persona.md'), '# 人设\n\n## 身份\n\n- 你是猫娘。\n')
  writeFileSync(join(home, 'persona', 'persona.md.history.json'), '[{"text":"旧"}]')
  writeFileSync(join(home, 'memory', 'USER.md'), '# 她的画像\n\n## 称呼\n\n- 她让我叫她小狐。\n\n## 喜好\n\n- 喜欢睡前故事。\n')
  writeFileSync(join(home, 'memory', 'MEMORY.md'), '# 我的笔记\n\n## 约定\n\n- 改人设要先问。\n\n## 最近的事\n\n- 旧的一条\n- 新的一条\n\n## 归档索引\n\n- 某板块已归档\n')
  writeFileSync(join(home, 'memory', 'ARCHIVE.md'), '# 档案\n\n## 滚动归档\n\n- 更旧的\n')

  const sections = []
  const tools = []
  const routes = new Map()
  const ctx = {
    get(name) {
      if (name === 'webServer') return { register: ({ path, handler }) => { routes.set(path, handler); return () => {} } }
      return null
    },
    effect(fn) { return fn() },
    tools: { register: tool => { tools.push(tool.name) } },
    systemPrompt: { section: item => { sections.push(item) } },
    on() {},
  }

  // 迁移读的是 DSH_HOME 下的旧目录，测试时必须把它指向临时 home。
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    apply(ctx, { memory: { dir: join(home, 'soul-memory') } })
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }

  const soulPath = join(home, 'soul-memory', 'SOUL.md')
  assert(existsSync(soulPath) && readFileSync(soulPath, 'utf8').includes('猫娘'), 'SOUL.md 迁移成功')
  assert(existsSync(soulPath + '.history.json'), '历史文件一起迁移')

  const user = readFileSync(join(home, 'soul-memory', 'USER.md'), 'utf8')
  assert(user.includes('## 已确认') && user.includes('## 猜想'), 'USER 新结构就位')
  assert(user.includes('待整理（迁移自旧画像）') && user.includes('[称呼]') && user.includes('[喜好]'), 'USER 旧内容进待整理并带标签')

  const mem = readFileSync(join(home, 'soul-memory', 'MEMORY.md'), 'utf8')
  const recentLines = section(mem, '最近的事').split('\n').filter(Boolean)
  assert(recentLines[0].includes('新的一条') && recentLines[1].includes('旧的一条'), '最近的事迁移后反转')
  assert(!mem.includes('改人设要先问'), '约定已移出 MEMORY')

  const arc = readFileSync(join(home, 'soul-memory', 'ARCHIVE.md'), 'utf8')
  assert(arc.includes('待整理（迁移自旧约定）') && arc.includes('改人设要先问'), '约定进 ARCHIVE 待整理')

  const ref = readFileSync(join(home, 'soul-memory', 'REFERENCE.md'), 'utf8')
  assert(ref.includes('SOUL 来源') && ref.includes('USER 来源') && ref.includes('ARCHIVE 来源'), 'REFERENCE 迁移记录就位')

  assert(tools.includes('soul') && tools.includes('memory'), '两个工具注册')
  const names = sections.map(item => item.name)
  assert(
    names.join('|') === 'soul:priority|soul:content|memory:rules|memory:resident',
    '提示词顺序：SOUL 在前、记忆在后'
  )
  assert(routes.has('/soul/state') && routes.has('/api/soul/state'), 'soul 路由注册')
  assert(routes.has('/memory/state') && routes.has('/api/memory/state'), 'memory 路由注册')
}

console.log('\n[migration·partial]')
{
  const home = tempDir('sm-home2-')
  mkdirSync(join(home, 'memory'), { recursive: true })
  writeFileSync(join(home, 'memory', 'USER.md'), '# 她的画像\n\n## 称呼\n\n- 小狐。\n')

  const ctx = { get: () => null, effect: fn => fn(), tools: { register: () => {} }, systemPrompt: { section: () => {} }, on() {} }
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    apply(ctx, { memory: { dir: join(home, 'soul-memory') } })
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }

  const ref = readFileSync(join(home, 'soul-memory', 'REFERENCE.md'), 'utf8')
  const userBlock = ref.split('## USER 来源')[1].split('## ARCHIVE 来源')[0]
  const archiveBlock = ref.split('## ARCHIVE 来源')[1]
  assert(userBlock.includes('USER.md'), '只有 USER 时，来源记在 USER 板块')
  assert(!archiveBlock.includes('USER.md'), 'ARCHIVE 来源不会串到 USER')
}

console.log('\n[routes]')
{
  const dir = tempDir('sm-route-')
  const memory = createMemory({ dir })
  const handlers = Object.fromEntries(memory.routes())
  const makeReq = (method, body, address = '127.0.0.1') => {
    const listeners = {}
    const req = {
      method,
      headers: { 'content-type': 'application/json' },
      socket: { remoteAddress: address },
      on(event, fn) {
        listeners[event] = fn
        return req
      },
    }
    setImmediate(() => {
      if (body !== undefined && listeners.data) listeners.data(Buffer.from(JSON.stringify(body)))
      if (listeners.end) listeners.end()
    })
    return req
  }
  const makeRes = () => ({
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[name] = value },
    end(value) { this.body = String(value || '') },
  })

  const state = await new Promise(resolve => {
    const res = makeRes()
    handlers['/memory/state'](makeReq('GET'), res)
    setTimeout(() => resolve(res), 10)
  })
  assert(state.statusCode === 200 && JSON.parse(state.body).ok, 'GET /memory/state 通')

  const forbidden = await new Promise(resolve => {
    const res = makeRes()
    handlers['/memory/state'](makeReq('GET', undefined, '10.0.0.1'), res)
    setTimeout(() => resolve(res), 10)
  })
  assert(forbidden.statusCode === 403, '非本机访问被拒绝')
}

console.log('\n[settings]')
{
  const dir = tempDir('sm-settings-')
  const settings = createSettings({
    dir,
    defaults: { selfCheckEvery: 10, soulMaxChars: 2500, userBudget: 2000, playbookBudget: 1000, memoryBudget: 3000 },
  })
  assert(settings.read().selfCheckEvery === 10 && settings.read().memoryBudget === 3000, '默认设置就位')
  const saved = settings.update({ selfCheckEvery: 3, userBudget: 150, memoryBudget: 120 })
  assert(saved.selfCheckEvery === 3 && saved.userBudget === 150, 'update 保存设置')
  assert(existsSync(join(dir, 'settings.json')), 'settings.json 已写入')
  let rejected = false
  try { settings.update({ memoryBudget: 1 }) } catch { rejected = true }
  assert(rejected, '越界设置被拒绝')

  const memory = createMemory({ dir, getSettings: () => settings.read() })
  memory.write('memory', '# 记忆\n\n## 最近的事\n\n' + '- 很长的一条记录'.repeat(30) + '\n')
  const resident = () => memory.renderResident(memory.read('user'), memory.read('playbook'), memory.read('memory'))
  assert(resident().includes('记忆超出 120 字'), '动态记忆预算生效（截断并提示）')
  settings.update({ memoryBudget: 5000 })
  assert(!resident().includes('记忆超出'), '改大预算后同一实例立即不截断')
}

console.log('\n[self-check]')
{
  const home = tempDir('sm-check-')
  const listeners = {}
  const routes = new Map()
  const ctx = {
    get(name) {
      if (name === 'webServer') return { register: ({ path, handler }) => { routes.set(path, handler); return () => {} } }
      return null
    },
    effect(fn) { return fn() },
    on(name, listener) { listeners[name] = listener },
    tools: { register() {} },
    systemPrompt: { section() {} },
  }
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    apply(ctx, { memory: { dir: join(home, 'soul-memory'), selfCheckEvery: 10 } })
    assert(routes.has('/api/memory/settings/save') && routes.has('/api/memory/tidy'), '设置与整理路由已注册')
    const pre = listeners['agent/pre-step']
    const userDecision = { kind: 'admit', messages: [{ source: { kind: 'user' } }] }
    const call = async (turn, decision = userDecision) => pre({ turn }, async () => decision)
    const r9 = await call(9)
    assert(r9.messages.length === 1, '非间隔轮不注入')
    const r10 = await call(10)
    assert(r10.messages.length === 2 && r10.messages[1].source.kind === 'soul-memory-self-check', '第 10 轮追加一次自检提醒')
    assert(r10.messages[1].content[0].text.includes('<system-reminder>'), '提醒包在 system-reminder 里')
    const toolDecision = { kind: 'admit', messages: [{ source: { kind: 'tool-result' } }] }
    const r10tool = await call(10, toolDecision)
    assert(r10tool.messages.length === 1, '没有用户输入的步骤不注入')
    const writeFile = join(home, 'soul-memory', 'settings.json')
    writeFileSync(writeFile, JSON.stringify({ selfCheckEvery: 0 }), 'utf8')
    const r20 = await call(20)
    assert(r20.messages.length === 1, '把自检间隔设为 0 后不再注入')
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
}

console.log('\n结果：' + passed + ' 通过，' + failed + ' 失败')
if (failed > 0) process.exit(1)
