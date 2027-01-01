# SKILL platform（`@local/skill-platform`）

左侧栏里的「SKILL 平台」页面。页面内容不是写死的：它来自**本地目录**或**一个 Git 仓库**里的一整个 React 项目，保存/同步后页面就地重新渲染，不需要重启 DSH，也不需要手动刷新浏览器。页面同时把 `content/skill/` 里用标准 **SKILL.md** 格式声明的技能安装进 DSH 全局技能层——打开开关，模型下一步就能调用；这些技能文件本身也能原样拷去其他 agent 复用。

English summary: this bundle adds a sidebar page that renders a React project it bundles on demand, from a local directory or a Git repository. Skills are authored as standard `SKILL.md` agent-skill folders under `content/skill/`; the page lists them in a card grid, installs them into DSH's skill registry via a switch, and shows each skill's full instructions plus copy-paste usage examples. The same `SKILL.md` files drop into other agent frameworks unchanged.

## 快速上手

1. 点左侧栏的「SKILL 平台」打开页面。
2. **Skill 页签**下是三栏技能卡片，每张卡片右下角是安装开关。
3. 打开开关 → 技能注册进 DSH，模型**下一步**即可调用；关闭 → 立即卸载。
4. 点卡片任意处 → 弹窗显示该技能的**完整使用说明**和**使用示例**（每条带「复制」按钮，把 `【…】` 占位符换成实际内容即可粘贴复用）。

## 内容来源

状态栏最左侧的胶囊显示当前来源，点它打开「内容来源」表单：

| 来源 | 字段 | 说明 |
| --- | --- | --- |
| 本地目录 | 目录 | 点「浏览…」用系统的目录选择器挑一个目录（写入绝对路径），也可以手填相对插件目录的路径（例如 `content`） |
| Git 仓库 | 仓库地址、分支、子目录 | `git clone --depth 1` 到 profile 状态目录的 `.skill-platform/repos/` 下；子目录用于「仓库里的子工程」 |

- 地址可以是 `https://…`、`git@…`、也可以是本机的另一个 Git 目录（走你机器上的 git 凭据，插件不保存 token）。
- 默认来源是 `cordis.patch.yml` 里的 Git 仓库 `git@github.com:SoldOut200114/my-skills.git`（分支 `master`）；首次加载会自动 clone，不需要先填表。
- 表单里的选择会写到 profile 状态目录的 `.skill-platform/source.json`，重启后仍然生效；「恢复默认」清掉这份覆盖，回到 `cordis.patch.yml` 里的默认来源。
- 首次指向一个仓库时，面板会自动开始克隆，状态条显示「正在同步内容…」，克隆完成后自动渲染。
- 运行时状态（来源覆盖、已装技能记录、仓库克隆、额外依赖）放在 profile 目录的 `.skill-platform/` 下（Web 默认是 `$DSH_HOME/profiles/web/.skill-platform/`），**不在插件安装目录里**；重装、升级插件不会清掉这些状态。旧版本放在插件包内的 `source.json` / `skills.json` 会在第一次启动时自动迁移过来。

## 技能：标准 SKILL.md 格式

### 目录结构

每个技能是 `content/skill/` 下的一个**文件夹**，里面放一个 `SKILL.md`：

```
content/skill/
├── hello-world/
│   └── SKILL.md
├── meeting-notes/
│   └── SKILL.md
└── code-review/
    └── SKILL.md
```

文件夹名就是技能 id（kebab-case）。**新增技能 = 新建文件夹 + 写 `SKILL.md`**，保存后页面自动出现新卡片，不用改任何代码。

### SKILL.md 怎么写

`SKILL.md` = YAML frontmatter + Markdown 正文，是通用的 agent skill 格式：

```markdown
---
name: code-review
description: 按正确性、可读性和风险三个角度审查代码，只提真正值得改的问题。
title: 代码审查
icon: 🔍
category: 开发
version: 1.0.0
tags: 代码, 审查
---

你是一名严格的代码审查者。

收到代码后，按下面的顺序检查，并只输出发现的问题：
1. 正确性：边界条件、空值、异常路径。
2. 可读性：命名、重复逻辑、过长的函数。
3. 风险：并发、性能、安全与兼容性。

每条问题给出：位置、原因、修改建议。

## 使用示例

请审查下面这段代码，只指出真正需要修改的问题：

【在此粘贴代码】

---

请重点审查下面代码的正确性和安全风险：

【在此粘贴代码】
```

### frontmatter 字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | 是* | 技能 id，kebab-case（`a-z`、`0-9`、单个 `-`），建议与文件夹同名；DSH 里的技能名就是它 |
| `description` | 是 | 一行描述，模型用它判断何时调用，卡片上也会显示 |
| `title` | 否 | 卡片显示的名称；缺省依次回退到 `name`、文件夹名 |
| `icon` | 否 | 卡片图标（emoji 或字符），缺省 `◆` |
| `category` | 否 | 分组，显示在卡片底部 |
| `version` | 否 | 版本号，显示在卡片底部 |
| `tags` | 否 | 标签，用逗号（`，` 或 `,`）分隔 |

\* `name` 缺省时用文件夹名兜底；但 id 必须是 kebab-case，否则该行带 `error`、不可安装。

### 正文与使用示例

- frontmatter 之后的 Markdown 正文就是**指令**（`instructions`），安装后模型读到的内容。
- 可选的 `## 使用示例` 小节（也认 `## Examples` / `## Usage`）列出**可复制的使用示例**：示例之间用单独一行 `---` 分隔，需要用户输入的地方用 `【…】` 占位。面板弹窗会把它们逐条列出并配「复制」按钮。
- 校验：`description` 或正文为空、id 非 kebab-case 时，该技能带 `error`，卡片提示「无法安装」，开关禁用。

### 安装与生效

- **安装** → 立即 `ctx.skills.register()` 进 DSH 全局技能层，模型**下一步**就能看到并 `skill` 加载正文。
- **卸载** → 立即注销，技能从目录消失。
- 开关状态写在 profile 状态目录的 `.skill-platform/skills.json`，插件重载或 DSH 重启后自动恢复；项目里已删除的技能在恢复时被丢弃并清理记录。

### 复用到其他 agent

`SKILL.md` 用的是通用 agent skill 约定（frontmatter `name`/`description` + Markdown 正文），`title`/`icon`/`tags` 等扩展字段别的框架会忽略。整个文件夹可以原样拷进其他 agent 框架的技能目录使用，无需修改。

## 渲染侧：在 panel.tsx 里使用技能

技能数据通过页面注入的能力模块拿到，内容不用知道路由或接口格式：

```tsx
import { useSkills } from '@skill-platform/api'

export default function Panel() {
  const { skills, loaded, error, toggle } = useSkills()
  // skills 每行：{ id, name, description, category, version, icon,
  //               tags, instructions, examples, installed, error }
  return skills.map((skill) => (
    <div key={skill.id}>
      {skill.name}
      <Switch
        checked={skill.installed}
        disabled={!!skill.error}
        onChange={() => toggle(skill.id, !skill.installed)}
      />
    </div>
  ))
}
```

`useSkills()` 返回：

| 字段 | 含义 |
| --- | --- |
| `skills` | 技能行数组（字段见上）；`error` 非空的行不要安装 |
| `loaded` | 是否已拿到第一份列表 |
| `error` | 最近一次请求的失败原因 |
| `missing` / `service` | `content/skill` 是否存在、当前组合有没有技能注册表 |
| `toggle(id, enabled)` | 安装 / 卸载，返回刷新后的快照 |
| `refresh()` | 重新读取声明与安装状态 |

不用 hook 也可以：`getSkills()`、`setSkill(id, enabled)`、`refreshSkills()`、`subscribeSkills(fn)`。

`content/panel.tsx` 就是一个完整示例：三栏等高卡片、安装开关、详情弹窗（使用说明 + 可复制示例）、明暗主题跟随宿主。

## 同步按钮

状态栏的「同步」会：

1. 本地来源：重新扫描目录（等效于强制刷新）。
2. Git 来源：`git fetch` + `git reset --hard FETCH_HEAD` 拉到最新提交。
3. 项目带 `package.json` 时安装/更新它声明的依赖（清单或 lockfile 变了才装）。
4. 清掉构建缓存，页面立刻重新渲染，状态条给出「同步完成：…」。

旁边的「重新加载」只重新执行当前内容（清掉组件内部状态），不访问网络。

## 依赖包（dayjs、antd 这类）

三条路径都有覆盖：

1. **自动补齐**：构建时 esbuild 报 `Could not resolve "dayjs"`，插件会把缺的包安装到 profile 状态目录的 `.skill-platform/deps/node_modules`，再重试一次构建。**不会修改你的项目文件**，也不影响别的项目；状态条会提示「已自动安装依赖：dayjs」。表单里的「缺失依赖」可选 `自动安装`（默认）或 `不自动安装`。
2. **项目自带依赖**：内容目录里有 `package.json`（远程仓库通常都有），同步时会在**该目录**里执行 `npm install`。
3. **页面自带的运行时**：`react`、`react-dom`、`react/jsx-runtime`、`@tanstack/react-virtual` 由 DSH 页面提供，永远不打进产物、也不重复安装——所以面板里的组件和宿主共用同一个 React，antd 的 Modal/Select 等 portal 也能正常工作。

## 可以写什么

- JSX / TSX、同目录或子目录的相对导入、`import './x.css'`、图片与字体（内联为 data URL）。
- 入口：`config.entry`（默认 `panel.tsx`），缺失时依次尝试 `panel.jsx`、`panel.js`、`index.tsx`、`index.jsx`、`index.js`、`src/panel.tsx`、`App.tsx`、`src/App.tsx`、`src/index.tsx`。入口必须默认导出一个 React 组件。

## 出错时

- 编译报错：页面底部红条给出 `文件:行:列` 和原因，上方保留上一次成功的内容。
- 组件运行时抛错：错误边界把堆栈显示在页面内，状态条变红，改好保存即恢复。
- 同步失败（仓库不可达、分支不存在、依赖装不上）：状态条显示「同步失败：…」并附 git/npm 的最后几行输出。
- 连不上构建服务：状态条变黄并提示重试。

## 刷新是怎么发生的

面板打开时每 700ms 取一次内容签名（`sha1`，按文件内容计算；Git 来源还会带上提交号）。版本没变时服务端只回几十字节的「未变化」，签名变了才重新用 esbuild 打包。面板关掉就不再轮询。

技能声明同理：`content/skill/` 的文件指纹变化后，宿主会重新解析 `SKILL.md`，页面下一轮询就能看到增删改。

## 边界

- 你写的代码以**本页权限**直接运行（可访问 `window`、`fetch`、`localStorage`），只有可导入的模块受限于页面提供的 React 家族。
- 页面 CSS 对整页生效，没有作用域隔离；建议给类名加前缀（示例内容用 `sp-`）。
- 远程仓库只读：插件不会往仓库里推送，也不会修改克隆下来的文件（依赖目录除外）。
- 自动安装会执行 npm 包的安装脚本；不接受的话把「缺失依赖」设为「不自动安装」，改为在内容目录／profile 状态目录的 `.skill-platform/deps` 里手动安装。
- 依赖 `esbuild`（已随本目录安装）。删掉 `node_modules` 后页面会提示缺少 esbuild，执行 `npm install` 恢复。
- 内容通过本页的模块求值渲染（`new Function`），因此若将来 DSH 页面启用严格 CSP 的 `unsafe-eval` 限制，这条路径需要替换。
- **改动生效范围**：内容目录（`panel.tsx`、`panel.css`、`skill/*/SKILL.md`）保存后即生效；宿主侧代码（`index.js`、`skill-store.js`、`client.js`）的改动需要重载插件或重启 DSH 才会生效。

## 结构

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host：来源解析、esbuild 打包、三条路由（内容 / 同步 / 来源 / 技能） |
| `source.js` | Host：来源规格与持久化、git 克隆与刷新、依赖安装、缺失包识别 |
| `skill-store.js` | Host：解析 `content/skill/*/SKILL.md`、注册/注销 DSH 技能、持久化开关状态 |
| `client.js` | Client：左侧栏入口、页面外壳、轮询、来源表单、同步按钮、错误边界，以及给内容用的 `@skill-platform/api` 能力 |
| `content/panel.tsx` | 本地来源的示例内容（可选；默认 Git 来源会用自己的 `index.tsx`） |
| `content/panel.css` | 对应样式（可以随便改） |
| `content/skill/<id>/SKILL.md` | 标准 agent skill 格式的技能声明（可以随便增删） |
| `.skill-platform/` | 旧版放在插件包内的运行时目录；现在状态在 profile 目录的 `.skill-platform/`（仓库克隆、额外依赖、来源覆盖、已装技能记录），不参与打包 |
