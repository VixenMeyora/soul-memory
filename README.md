# dsh-soul-memory（人格与记忆）

一个插件，六个文件，两个域：

| 域 | 文件 | 优先级 | 谁在维护 |
|---|---|---|---|
| SOUL | `SOUL.md` | 最高，注入系统提示最前端 | 用户亲自写，工具只在明确许可下修改 |
| 记忆 | `USER.md` / `PLAYBOOK.md` / `MEMORY.md` / `ARCHIVE.md` / `REFERENCE.md` | 低于 SOUL、高于临时对话 | 我维护，会整理、归档、检索 |

## 文件布局

```
$DSH_HOME/soul-memory/
  SOUL.md        AI 助手人设：身份 / 性格 / 说话风格 / 行为方式 / 价值观与边界
  USER.md        用户画像：## 已确认、## 猜想
  PLAYBOOK.md    常用操作手册：高频命令、路径、权限、门道
  MEMORY.md      记忆：## 归档索引、## 最近的事（新的在上）
  ARCHIVE.md     档案：低频经验、旧内容，不常驻
  REFERENCE.md   来源索引：SOUL / USER / PLAYBOOK / ARCHIVE 条目的出处
  settings.json  运行时设置：自检间隔与各块注入字数（面板「设置」页签保存，可选；不存在时用默认值）
  SOUL.md.history.json   人设撤销历史（最近 50 次）
  .history.json          其余五份文件的修改历史（最近 100 次）
```

## 预算

| 文件 | 预算 | 截断规则 |
|---|---|---|
| SOUL.md | 2500 字 | 超出截断并警告，实际约 1500 |
| USER.md | 2000 字 | 超出只输入前面的部分 |
| PLAYBOOK.md | 1000 字 | 超出只输入前面的部分 |
| MEMORY.md | 3000 字 | 超出只输入前面的部分（新的在前，切掉的是最旧的） |
| ARCHIVE.md | 无 | 不常驻，按需检索 |
| REFERENCE.md | 无 | 不常驻，按需检索 |

占用到 70% / 90% 时，面板会变色，系统提示和保存结果里也会提醒整理。

## 工具

`soul`：`view` / `set` / `add` / `remove` / `undo`（管 SOUL.md）

`memory`：

| 动作 | 说明 |
|---|---|
| `save` | 追加一条；`memory` 默认写「最近的事」（新的在前、自动加日期），`user` 默认写「猜想」，`playbook` 默认写「操作手册」，`archive` 默认写「经验」 |
| `search` | 空格分隔多个关键词，常驻与档案、来源一起搜 |
| `read` / `list` | 读全文或某个板块 / 看各文件字数与占用 |
| `forget` | 删除条目，传整行或半句话都能定位；同步清理 REFERENCE 来源 |
| `replace` | 用 `match` 定位旧条目、`text` 写新内容 |
| `compact` | 把 MEMORY 的整个板块搬进 ARCHIVE，常驻只留索引 |

`save` / `replace` / `soul add` 支持 `source` 参数，会往 REFERENCE 记一条来源。

## 内置技能

`memory-tidy`：整理记忆的完整流程（列清单 → 逐条建议 → 用户确认 → 执行 → 重新统计）。
判定里专门有一条：**可复用的流程、命令、参数、踩坑（「某类活怎么干」）写回技能，不留回声**；PLAYBOOK 只收技能没覆盖的通用门道（路径、权限、环境限制）。
技能跟插件一起发布，注册在 `ctx.get('skills')`。

## 运行时设置与周期自检

面板「设置」页签改的是数据目录 `settings.json`（与 `cordis.patch.yml` 的默认值分离，升级不会被覆盖）：

| 设置项 | 默认 | 说明 |
|---|---|---|
| 自检间隔（轮） | `10` | 每多少轮做一次轻量自检；`0` 关闭 |
| SOUL 注入字数 | `2500` | `0` 表示不限制 |
| 用户画像注入字数 | `2000` | 每轮最多注入多少字 |
| 操作手册注入字数 | `1000` | 每轮最多注入多少字 |
| 记忆注入字数 | `3000` | 每轮最多注入多少字 |

- 改的是「最多注入多少字」，文件内容不会被删；超出部分不输入，面板照旧显示占用百分比。保存后下一轮生效。
- **周期自检**：监听 `agent/pre-step`，在 `turn % 自检间隔 === 0` 且该步带用户输入时，追加一条一次性的 `<system-reminder>`，只提醒模型回看最近对话、有值得长期留下的事实或结果就 `save` 一条，没有就略过。不自动写、不弹窗、不常驻；**自检不是整理**，提醒里明确不要归档、不要动 SOUL / USER / PLAYBOOK。
- 真正的整理仍由用户说「整理记忆」或占用到 70% 提醒线触发（`memory-tidy` 流程）。
- **「开新对话整理记忆」按钮**：`POST /api/memory/tidy`（或 `/memory/tidy`）→ 宿主 `sessionController.create({})` 新开会话并 `prompt` 一条开始指令 → 面板用 `uiWorkspace.openSession(sessionId)` 打开它。新会话自动按 `memory-tidy` 流程先列清单、等确认。

面板路由：`GET /api/memory/settings`、`POST /api/memory/settings/save`、`POST /api/memory/tidy`（均有 `/memory/...` 无 `/api` 变体）。

## 面板

侧栏「人格与记忆」：人格 / 用户画像 / 操作 / 记忆 / 档案 / 来源 六个页签。保存即生效；人格页签多一个「撤销上一版」。

## 旧数据迁移

第一次加载时，如果 `$DSH_HOME/persona/persona.md`、`$DSH_HOME/memory/{USER,MEMORY,ARCHIVE}.md` 存在且新目录还没有对应文件，会自动复制过来：

- `persona.md` → `SOUL.md`（历史文件一起搬，去掉「用户偏好」板块）
- 旧 USER.md 的板块内容 → `## 待整理（迁移自旧画像）`，逐条带原板块标签
- 旧 MEMORY.md 的「最近的事」整块反转（新的在上），「约定」搬进 ARCHIVE 的 `## 待整理（迁移自旧约定）`
- 生成 REFERENCE 的迁移来源记录

旧文件保留不动，不会删除。

## 配置

| 字段 | 默认 | 说明 |
|---|---|---|
| `soul.enabled` | `true` | 关掉后不注册 soul 工具与提示词段 |
| `soul.order` | `-2000` | 越小越靠前 |
| `soul.maxChars` | `2500` | SOUL 注入长度上限 |
| `memory.enabled` | `true` | 关掉后不注册 memory 工具与提示词段 |
| `memory.order` | `soul.order + 100` | 必须晚于 SOUL |
| `memory.userBudget` | `2000` | USER.md 常驻预算 |
| `memory.playbookBudget` | `1000` | PLAYBOOK.md 常驻预算 |
| `memory.memoryBudget` | `3000` | MEMORY.md 常驻预算 |
| `memory.warnAt` | `0.7` | 占用提醒线 |
| `memory.criticalAt` | `0.9` | 占用告警线 |
| `memory.selfCheckEvery` | `10` | 自检间隔默认值；运行时可被 `settings.json` 覆盖，`0` 关闭 |
| `memory.dir` | `$DSH_HOME/soul-memory` | 六份文件的目录 |

## 测试

```
node test-local.mjs
```

不启动 DSH，用临时目录跑完两个域的主要动作、迁移、预算截断、70% 提醒、REFERENCE 同步、提示词顺序与面板路由。
