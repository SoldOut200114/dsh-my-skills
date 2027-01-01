/**
 * SKILL platform: a sidebar entry that opens a page whose content is the React
 * project in this package's `content/` directory. The Host bundles that project
 * and serves it as CommonJS; this half evaluates it against the page's own
 * React, renders it under an error boundary, and polls for a rebuilt bundle so
 * a saved file reaches the open page without a reload.
 */
window.__ModuleLoader__.load({
  id: '@local/skill-platform',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    /** The page's directory picker, installed only by a composition that has one. */
    let pickDirectory = null
    /** Built lazily so it can capture the module's React, and shared by every panel. */
    let SKILL_API = null

    const NS = 'skill-platform'
    const PANEL_ID = 'skill-platform'
    const ENTRY_ORDER = 30
    const ENDPOINT = '/skill-platform/api/panel'
    const SYNC_ROUTE = '/skill-platform/api/sync'
    const SOURCE_ROUTE = '/skill-platform/api/source'
    const SKILLS_ROUTE = '/skill-platform/api/skills'
    /** The bare specifier panel content imports for the skill capability. */
    const SKILL_API_ID = '@skill-platform/api'
    const POLL_MS = 700
    const REQUEST_TIMEOUT = 30000
    const FLASH_MS = 5000

    const zh = {
      entry: 'SKILL 平台',
      loading: '正在加载内容…',
      updated: '已更新 {time}',
      waiting: '等待内容',
      rebuilding: '构建中…',
      buildFailed: '构建失败',
      runtimeFailed: '组件运行出错',
      networkFailed: '无法连接插件服务',
      networkHint: '确认 DSH 仍在运行，然后点「重试」。',
      timeout: '请求超过 {seconds} 秒没有响应',
      reload: '重新加载',
      retry: '重试',
      staleNote: '仍显示上一次成功的内容',
      editHint: '编辑 {file} 并保存，这个页面会自动更新。',
      pathTip: '内容目录：{path}',
      crashTitle: '这个组件抛出了错误',
      crashHint: '修好 {file} 并保存即可恢复。',
      sync: '同步',
      syncingButton: '同步中…',
      syncing: '正在同步内容…',
      synced: '同步完成：{message}',
      syncFailed: '同步失败：{message}',
      installed: '已自动安装依赖：{packages}',
      source: '内容来源',
      sourceLocal: '本地目录',
      sourceGit: 'Git 仓库',
      dirLabel: '目录',
      browse: '浏览…',
      picking: '选择中…',
      browseUnavailable: '这个页面没有目录选择器，请手动输入路径。',
      repoLabel: '仓库地址',
      refLabel: '分支',
      subdirLabel: '子目录',
      installLabel: '缺失依赖',
      installAuto: '自动安装',
      installNever: '不自动安装',
      apply: '应用并同步',
      applying: '应用并同步中…',
      resetSource: '恢复默认',
      cancel: '取消',
      revision: '版本 {revision}',
      sourceHint: '本地目录相对插件目录解析；仓库会克隆到本插件的 .skill-platform 下，点「同步」重新拉取。',
      sourceLocalChip: '本地 · {dir}',
    }

    const en = {
      entry: 'SKILL platform',
      loading: 'Loading content…',
      updated: 'Updated {time}',
      waiting: 'Waiting for content',
      rebuilding: 'Building…',
      buildFailed: 'Build failed',
      runtimeFailed: 'Component crashed',
      networkFailed: 'Cannot reach the plugin service',
      networkHint: 'Check that DSH is still running, then press Retry.',
      timeout: 'No response after {seconds} seconds',
      reload: 'Reload',
      retry: 'Retry',
      staleNote: 'Still showing the last successful build',
      editHint: 'Edit {file} and save; this page updates itself.',
      pathTip: 'Content directory: {path}',
      crashTitle: 'This component threw an error',
      crashHint: 'Fix {file} and save to recover.',
      sync: 'Sync',
      syncingButton: 'Syncing…',
      syncing: 'Syncing the content…',
      synced: 'Synced: {message}',
      syncFailed: 'Sync failed: {message}',
      installed: 'Installed dependencies: {packages}',
      source: 'Content source',
      sourceLocal: 'Local directory',
      sourceGit: 'Git repository',
      dirLabel: 'Directory',
      browse: 'Browse…',
      picking: 'Choosing…',
      browseUnavailable: 'This page has no directory picker; type the path instead.',
      repoLabel: 'Repository',
      refLabel: 'Branch',
      subdirLabel: 'Subdirectory',
      installLabel: 'Missing packages',
      installAuto: 'Install automatically',
      installNever: 'Never install',
      apply: 'Apply and sync',
      applying: 'Applying…',
      resetSource: 'Use defaults',
      cancel: 'Cancel',
      revision: 'revision {revision}',
      sourceHint: 'The local directory is resolved against the plugin directory; a repository is cloned under this plugin\'s .skill-platform and refreshed when you press Sync.',
      sourceLocalChip: 'local · {dir}',
    }

    /** Create the element a JSX runtime helper describes, without a JSX runtime package. */
    function createFromRuntime(type, props, key) {
      const { children, ...rest } = props === null || props === undefined ? {} : props
      const merged = key === undefined ? rest : { key, ...rest }
      if (children === undefined) return React.createElement(type, merged)
      if (Array.isArray(children)) return React.createElement(type, merged, ...children)
      return React.createElement(type, merged, children)
    }

    const JSX_RUNTIME = {
      Fragment: React.Fragment,
      jsx: createFromRuntime,
      jsxs: createFromRuntime,
      jsxDEV: createFromRuntime,
    }

    /**
     * The capability panel content imports to drive its own skill switches:
     * `import { useSkills } from '@skill-platform/api'`.
     *
     * It is a plain module object, so both hooks and imperative calls work, and
     * the content never needs to know a route or a wire format.
     */
    function createSkillApi() {
      const listeners = new Set()
      let snapshot = { rows: [], missing: false, service: true, error: null, loaded: false }

      const emit = () => {
        for (const listener of listeners) listener()
      }
      const update = (next) => {
        snapshot = { ...snapshot, ...next }
        emit()
      }

      /** Fetch the declared skills and their install state. */
      const refresh = async () => {
        try {
          const response = await fetch(SKILLS_ROUTE, {
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { accept: 'application/json' },
          })
          if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim())
          const body = await response.json()
          update({
            rows: Array.isArray(body.rows) ? body.rows : [],
            missing: body.missing === true,
            service: body.service !== false,
            error: null,
            loaded: true,
          })
        } catch (error) {
          update({ error: error instanceof Error ? error.message : String(error), loaded: true })
        }
        return snapshot
      }

      /** Install or remove one skill; resolves with the refreshed list. */
      const setSkill = async (id, enabled) => {
        try {
          const body = await postJson(SKILLS_ROUTE, { id, installed: enabled === true })
          update({
            rows: Array.isArray(body.rows) ? body.rows : snapshot.rows,
            missing: body.missing === true,
            service: body.service !== false,
            error: body.ok === false ? (body.message ?? 'Could not change the skill.') : null,
            loaded: true,
          })
        } catch (error) {
          update({ error: error instanceof Error ? error.message : String(error) })
        }
        return snapshot
      }

      /** Subscribe to the skill list; the hook below is a thin wrapper. */
      const subscribe = (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }
      const read = () => snapshot

      /** `const { skills, toggle, refresh, error } = useSkills()` */
      function useSkills() {
        const [, bump] = React.useState(0)
        React.useEffect(() => {
          const stop = subscribe(() => bump((value) => value + 1))
          if (!snapshot.loaded) void refresh()
          else void refresh()
          return stop
        }, [])
        return {
          skills: snapshot.rows,
          loaded: snapshot.loaded,
          missing: snapshot.missing,
          service: snapshot.service,
          error: snapshot.error,
          refresh,
          toggle: (id, enabled) => setSkill(id, enabled),
        }
      }

      return {
        __esModule: true,
        useSkills,
        getSkills: read,
        refreshSkills: refresh,
        setSkill,
        subscribeSkills: subscribe,
      }
    }

    /**
     * The modules a panel may import: the page's own instances, so a panel and the
     * host share one React (hooks need that) and portals reach the real DOM.
     */
    let pageModuleTable = null
    function modulesForPage() {
      if (pageModuleTable !== null) return pageModuleTable
      SKILL_API ??= createSkillApi()
      const table = {
        'react': React,
        'react/jsx-runtime': JSX_RUNTIME,
        'react/jsx-dev-runtime': JSX_RUNTIME,
      }
      for (const id of ['react/jsx-runtime', 'react-dom', 'react-dom/client', '@tanstack/react-virtual']) {
        try {
          const provided = require(id)
          if (provided !== null && provided !== undefined) table[id] = provided
        } catch (error) {
          // A composition without that row keeps the built-in fallback above.
        }
      }
      table[SKILL_API_ID] = SKILL_API
      pageModuleTable = table
      return table
    }

    /**
     * Evaluate the bundled project against the page's React.
     * @returns the component the entry file default-exports.
     */
    function evaluateBundle(payload) {
      const available = modulesForPage()
      const requireExternal = (id) => {
        if (Object.prototype.hasOwnProperty.call(available, id)) return available[id]
        throw new Error(`Cannot import "${id}": this page provides react, react-dom, @tanstack/react-virtual, and ${SKILL_API_ID}.`)
      }
      const moduleRecord = { exports: {} }
      // eslint-disable-next-line no-new-func -- the Host already bundled the project.
      const run = new Function('require', 'module', 'exports', payload.js)
      run(requireExternal, moduleRecord, moduleRecord.exports)
      const exported = moduleRecord.exports
      const candidate = exported !== null && exported !== undefined && 'default' in exported
        ? exported.default
        : exported
      if (isComponentType(candidate)) return candidate
      throw new Error(`The entry ${payload.entry} must default-export a React component.`)
    }

    function isComponentType(value) {
      if (typeof value === 'function') return true
      return typeof value === 'object' && value !== null && value.$$typeof !== undefined
    }

    /** POST one JSON body to the Host and read its JSON answer. */
    async function postJson(path, body) {
      const response = await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      const answer = await response.json().catch(() => null)
      if (!response.ok) throw new Error(answer === null || answer === undefined ? `HTTP ${response.status}` : (answer.message ?? `HTTP ${response.status}`))
      return answer ?? {}
    }

    /** The sidebar-style label for one source, in the page's language. */
    function sourceLabel(source, t) {
      if (source === null || source === undefined) return t('source')
      if (source.kind === 'git') {
        const repo = String(source.repo ?? '').replace(/^[a-z+]+:\/\//i, '').replace(/\.git$/, '')
        const ref = source.ref === '' || source.ref === undefined ? 'HEAD' : source.ref
        const revision = source.revision === null || source.revision === undefined ? '' : ` @${source.revision}`
        return `${repo} ${ref}${revision}`
      }
      const dir = String(source.dir ?? 'content')
      const short = dir.startsWith('/') ? (dir.split('/').filter((part) => part !== '').pop() ?? dir) : dir
      return t('sourceLocalChip', { dir: short })
    }

    /** Keep a crashed component inside the page instead of blanking the slot entry. */
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error, info) {
        console.error('skill-platform: panel component crashed', error, info?.componentStack)
        if (typeof this.props.onCrash === 'function') this.props.onCrash(error)
      }

      render() {
        const { error } = this.state
        if (error !== null) {
          return h(CrashCard, { error, file: this.props.file, t: this.props.t })
        }
        return this.props.children
      }
    }

    function CrashCard({ error, file, t }) {
      const message = error instanceof Error ? error.message : String(error)
      const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack : ''
      return h('div', { className: 'skpl-fill' },
        h('div', { className: 'skpl-card', role: 'alert' },
          h('div', { className: 'skpl-card-title' }, t('crashTitle')),
          h('pre', { className: 'skpl-pre' }, stack === '' ? message : stack),
          h('p', { className: 'skpl-hint' }, t('crashHint', { file }))))
    }

    function NoticeCard({ title, message, hint, action }) {
      return h('div', { className: 'skpl-fill' },
        h('div', { className: 'skpl-card', role: 'alert' },
          h('div', { className: 'skpl-card-title' }, title),
          h('pre', { className: 'skpl-pre' }, message),
          hint === null ? null : h('p', { className: 'skpl-hint' }, hint),
          action === null ? null : action))
    }

    function clockOf(timestamp) {
      const date = new Date(timestamp)
      const pad = (value) => String(value).padStart(2, '0')
      return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    const CSS = `
.skpl-page {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}
/* Only macOS needs the window's top strip cleared here: Windows in-frame
   content is already padded by the frame. Matches the host's entry pages. */
html[data-platform="darwin"] .skpl-page {
  padding-top: var(--dsh-frame-top-clearance, 0px);
}
.skpl-bar {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  height: 34px;
  padding: 0 12px 0 16px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.skpl-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-state-idle-primary);
}
.skpl-dot[data-tone="ok"] {
  background: var(--dsw-alias-state-success-primary);
}
.skpl-dot[data-tone="warn"] {
  background: var(--dsw-alias-state-warn-primary);
}
.skpl-dot[data-tone="error"] {
  background: var(--dsw-alias-state-error-primary);
}
.skpl-src {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  max-width: 46%;
  height: 24px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 11.5px;
  line-height: 16px;
  cursor: pointer;
}
.skpl-src:hover {
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 6%, transparent);
  color: var(--dsw-alias-label-primary);
}
.skpl-src:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.skpl-src-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.skpl-note {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.skpl-actions {
  display: flex;
  flex: none;
  gap: 6px;
  margin-left: auto;
}
.skpl-btn {
  flex: none;
  height: 24px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.skpl-btn:hover:not(:disabled) {
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 7%, transparent);
  color: var(--dsw-alias-label-primary);
}
.skpl-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.skpl-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.skpl-btn-primary {
  border-color: color-mix(in oklab, var(--dsw-alias-brand-primary) 45%, var(--dsw-alias-border-l2));
  color: var(--dsw-alias-brand-primary);
}
.skpl-btn-primary:hover:not(:disabled) {
  background: color-mix(in oklab, var(--dsw-alias-brand-primary) 12%, transparent);
  color: var(--dsw-alias-brand-primary);
}
.skpl-layer {
  position: absolute;
  inset: 0;
  z-index: 30;
}
.skpl-veil {
  position: absolute;
  inset: 0;
}
.skpl-sheet {
  position: absolute;
  top: 38px;
  left: 12px;
  right: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-sizing: border-box;
  max-width: 520px;
  padding: 14px 16px 16px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-overlay);
  box-shadow: var(--dsw-elevation-soft, 0 12px 32px rgba(0, 0, 0, 0.18));
  color: var(--dsw-alias-label-primary);
}
.skpl-sheet-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
}
.skpl-toggle {
  display: flex;
  gap: 6px;
}
.skpl-seg {
  height: 26px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}
.skpl-seg[aria-pressed="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: color-mix(in oklab, var(--dsw-alias-brand-primary) 12%, transparent);
  color: var(--dsw-alias-brand-primary);
}
.skpl-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.skpl-field > label {
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
}
.skpl-input {
  box-sizing: border-box;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 7px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 12.5px;
}
.skpl-input:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.skpl-row {
  display: flex;
  gap: 8px;
}
.skpl-grow {
  flex: 1;
  min-width: 0;
}
.skpl-browse {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
}
.skpl-sheet-hint {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 17px;
}
.skpl-skill-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 320px;
  overflow: auto;
}
.skpl-skill {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: 9px;
  background: var(--dsw-alias-bg-layer-1);
}
.skpl-skill[data-broken="true"] {
  border-color: color-mix(in oklab, var(--dsw-alias-state-error-primary) 35%, var(--dsw-alias-border-l1));
  background: color-mix(in oklab, var(--dsw-alias-state-error-primary) 5%, var(--dsw-alias-bg-layer-1));
}
.skpl-skill-icon {
  flex: none;
  font-size: 16px;
  line-height: 20px;
}
.skpl-skill-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.skpl-skill-name {
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 18px;
}
.skpl-skill-desc {
  overflow: hidden;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.skpl-skill-empty {
  padding: 10px 2px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.skpl-switch {
  position: relative;
  flex: none;
  width: 32px;
  height: 18px;
  padding: 0;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}
.skpl-switch[aria-checked="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-brand-primary);
}
.skpl-switch:disabled {
  opacity: 0.45;
  cursor: default;
}
.skpl-switch:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.skpl-switch-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--dsw-alias-label-primary);
  transition: transform 120ms ease, background 120ms ease;
}
.skpl-switch[aria-checked="true"] .skpl-switch-knob {
  background: #fff;
  transform: translateX(14px);
}
.skpl-sheet-foot {
  display: flex;
  gap: 8px;
  margin-top: 2px;
}
.skpl-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
}
.skpl-fill {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 100%;
  min-height: 0;
  padding: 24px;
}
.skpl-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-sizing: border-box;
  width: 100%;
  max-width: 720px;
  max-height: 100%;
  overflow: auto;
  padding: 18px 20px;
  border: 0.5px solid color-mix(in oklab, var(--dsw-alias-state-error-primary) 30%, var(--dsw-alias-border-l1));
  border-radius: 14px;
  background: color-mix(in oklab, var(--dsw-alias-state-error-primary) 5%, var(--dsw-alias-bg-layer-1));
}
.skpl-card[data-tone="quiet"] {
  border-color: var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}
.skpl-card-title {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 21px;
}
.skpl-card .skpl-btn {
  align-self: flex-start;
  margin-left: 0;
}
.skpl-hint {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 20px;
}
.skpl-pre {
  margin: 0;
  overflow: auto;
  color: var(--dsw-alias-state-error-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 19px;
  white-space: pre-wrap;
  word-break: break-word;
}
.skpl-panel {
  flex: none;
  max-height: 42%;
  overflow: auto;
  padding: 10px 16px 12px;
  border-top: 0.5px solid color-mix(in oklab, var(--dsw-alias-state-error-primary) 32%, var(--dsw-alias-border-l1));
  background: color-mix(in oklab, var(--dsw-alias-state-error-primary) 6%, var(--dsw-alias-bg-base));
}
.skpl-panel-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
}
.skpl-panel-note {
  margin-left: auto;
  color: var(--dsw-alias-label-secondary);
  font-weight: 400;
}
.skpl-skeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  max-width: 420px;
}
.skpl-skeleton span {
  display: block;
  height: 12px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
}
.skpl-skeleton span:nth-child(1) {
  width: 46%;
}
.skpl-skeleton span:nth-child(2) {
  width: 100%;
}
.skpl-skeleton span:nth-child(3) {
  width: 72%;
}
.skpl-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
@media (max-width: 767px) {
  .skpl-src {
    max-width: 40%;
  }
  .skpl-sheet {
    left: 8px;
    right: 8px;
  }
  .skpl-fill {
    padding: 16px;
  }
}
`

    /** The sidebar glyph: a framed page with a code mark, drawn on currentColor. */
    function PlatformGlyph({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: 'false',
        style: { display: 'block' },
      },
      h('rect', { x: 3.4, y: 4.6, width: 17.2, height: 14.8, rx: 2.8 }),
      h('path', { d: 'M3.4 9h17.2' }),
      h('path', { d: 'M10 12.4 8.4 14l1.6 1.6M14 12.4l1.6 1.6-1.6 1.6' }))
    }

    /** The source chip's glyph: a repository mark, drawn on currentColor. */
    function SourceGlyph() {
      return h('svg', {
        width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: 'false', style: { display: 'block', flex: 'none' },
      },
      h('circle', { cx: 6.5, cy: 6, r: 2.2 }),
      h('circle', { cx: 6.5, cy: 18, r: 2.2 }),
      h('circle', { cx: 17.5, cy: 9, r: 2.2 }),
      h('path', { d: 'M6.5 8.2v7.6M8.7 6h6.6a2 2 0 0 1 2 2v0' }))
    }

    /** The Browse button's glyph: a folder outline, drawn on currentColor. */
    function FolderGlyph() {
      return h('svg', {
        width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: 'false', style: { display: 'block', flex: 'none' },
      },
      h('path', { d: 'M3.5 7.5a2 2 0 0 1 2-2h3.3l1.8 2h6.9a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z' }))
    }

    /** The main panel: the bundled project, refreshed whenever its files change. */
    function SkillPlatformPage(props) {
      const t = typeof props.t === 'function' ? props.t : (key, values) => substitute(en[key] ?? key, values)
      const [view, setView] = useState({ phase: 'loading', build: null, info: null, notice: null, updatedAt: null })
      const [busy, setBusy] = useState(false)
      const [action, setAction] = useState(null)
      const [flash, setFlash] = useState(null)
      const [sheet, setSheet] = useState(null)
      const [picking, setPicking] = useState(false)
      const [pickerReady, setPickerReady] = useState(false)
      const versionRef = useRef(null)
      const inFlightRef = useRef(false)
      const requestRef = useRef(null)
      const generationRef = useRef(0)
      const flashTimerRef = useRef(null)
      const tRef = useRef(t)
      tRef.current = t

      const refresh = useCallback(async (force) => {
        const translate = tRef.current
        if (inFlightRef.current) return
        inFlightRef.current = true
        const controller = new AbortController()
        requestRef.current = controller
        let timedOut = false
        const timeout = setTimeout(() => {
          timedOut = true
          controller.abort()
        }, REQUEST_TIMEOUT)
        try {
          let payload
          try {
            // An unchanged project answers with its version alone.
            const target = force || versionRef.current === null
              ? ENDPOINT
              : `${ENDPOINT}?since=${encodeURIComponent(versionRef.current)}`
            const response = await fetch(target, {
              credentials: 'same-origin',
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: controller.signal,
            })
            if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim())
            payload = await response.json()
          } catch (error) {
            // A cancelled request was replaced by a reload or the page closing.
            if (error instanceof Error && error.name === 'AbortError' && !timedOut) return
            const message = timedOut
              ? translate('timeout', { seconds: Math.round(REQUEST_TIMEOUT / 1000) })
              : (error instanceof Error ? error.message : String(error))
            setView((previous) => ({
              ...previous,
              phase: previous.build === null ? 'offline' : previous.phase,
              notice: { kind: 'network', title: translate('networkFailed'), message, hint: translate('networkHint') },
            }))
            return
          }
          if (payload.unchanged === true) return
          if (payload.syncing !== null && payload.syncing !== undefined) {
            versionRef.current = payload.version
            setView((previous) => ({
              ...previous,
              phase: previous.build === null ? 'loading' : previous.phase,
              notice: null,
              info: payload,
            }))
            return
          }
          if (!force && payload.version === versionRef.current) return
          versionRef.current = payload.version
          if (Array.isArray(payload.installed) && payload.installed.length > 0) {
            flashRef.current(translate('installed', { packages: payload.installed.join(', ') }), 'warn')
          }
          if (payload.error !== null && payload.error !== undefined) {
            const notice = {
              kind: 'build',
              title: translate('buildFailed'),
              message: payload.error.message,
              hint: payload.error.hint ?? translate('editHint', { file: payload.entry }),
            }
            setView((previous) => ({
              phase: previous.build === null ? 'failed' : 'stale',
              build: previous.build,
              info: payload,
              notice,
              updatedAt: Date.now(),
            }))
            return
          }
          let Component
          try {
            Component = evaluateBundle(payload)
          } catch (error) {
            const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
            setView((previous) => ({
              phase: previous.build === null ? 'failed' : 'stale',
              build: previous.build,
              info: payload,
              notice: { kind: 'runtime', title: translate('runtimeFailed'), message, hint: translate('editHint', { file: payload.entry }) },
              updatedAt: Date.now(),
            }))
            return
          }
          generationRef.current += 1
          setView({
            phase: 'ready',
            build: { Component, version: payload.version, css: payload.css ?? '', generation: generationRef.current },
            info: payload,
            notice: null,
            updatedAt: Date.now(),
          })
        } finally {
          clearTimeout(timeout)
          if (requestRef.current === controller) requestRef.current = null
          inFlightRef.current = false
        }
      }, [])

      useEffect(() => {
        let disposed = false
        let timer = null
        const tick = () => {
          timer = null
          if (disposed) return
          if (document.visibilityState === 'visible') refresh(false)
          timer = setTimeout(tick, POLL_MS)
        }
        tick()
        const onFocus = () => { refresh(false) }
        window.addEventListener('focus', onFocus)
        return () => {
          disposed = true
          if (timer !== null) clearTimeout(timer)
          window.removeEventListener('focus', onFocus)
          if (requestRef.current !== null) requestRef.current.abort()
        }
      }, [refresh])

      const showFlash = useCallback((text, tone) => {
        setFlash({ text, tone })
        if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current)
        flashTimerRef.current = setTimeout(() => {
          flashTimerRef.current = null
          setFlash(null)
        }, FLASH_MS)
      }, [])
      const flashRef = useRef(showFlash)
      flashRef.current = showFlash

      useEffect(() => () => {
        if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current)
      }, [])

      /** Run one Host action, report its outcome, then read the rebuilt content. */
      const runAction = useCallback(async (label, path, body, success) => {
        const translate = tRef.current
        setAction(label)
        try {
          const result = await postJson(path, body)
          if (result.ok === false) showFlash(translate('syncFailed', { message: result.message ?? '' }), 'error')
          else showFlash(success(result), 'ok')
          await refresh(true)
        } catch (error) {
          showFlash(translate('syncFailed', { message: error instanceof Error ? error.message : String(error) }), 'error')
        } finally {
          setAction(null)
        }
      }, [refresh, showFlash])

      const syncNow = useCallback(() => runAction('sync', SYNC_ROUTE, { sync: true },
        (result) => tRef.current('synced', { message: result.message ?? '' })), [runAction])

      const applySource = useCallback(() => {
        if (sheet === null) return
        const source = {
          kind: sheet.kind,
          dir: sheet.dir,
          repo: sheet.repo,
          ref: sheet.ref,
          subdir: sheet.subdir,
          install: sheet.install,
        }
        void runAction('apply', SOURCE_ROUTE, { source }, (result) => {
          setSheet(null)
          return tRef.current('synced', { message: result.message ?? '' })
        })
      }, [runAction, sheet])

      const resetSource = useCallback(() => {
        void runAction('reset', SOURCE_ROUTE, { reset: true }, (result) => {
          setSheet(null)
          return tRef.current('synced', { message: result.message ?? '' })
        })
      }, [runAction])

      const openSheet = useCallback(() => {
        setPickerReady(pickDirectory !== null)
        const source = view.info?.source ?? null
        setSheet({
          kind: source?.kind === 'git' ? 'git' : 'local',
          dir: source?.dir || 'content',
          repo: source?.repo ?? '',
          ref: source?.ref ?? '',
          subdir: source?.subdir ?? '',
          install: source?.install ?? 'auto',
        })
      }, [view.info])

      const edit = useCallback((field, value) => {
        setSheet((previous) => (previous === null ? previous : { ...previous, [field]: value }))
      }, [])

      /** Ask the page for a directory: the Host picker when the composition has one. */
      const pickDir = useCallback(async () => {
        if (pickDirectory === null) return
        setPicking(true)
        try {
          const chosen = await pickDirectory()
          if (typeof chosen === 'string' && chosen !== '') edit('dir', chosen)
        } catch (error) {
          showFlash(tRef.current('syncFailed', { message: error instanceof Error ? error.message : String(error) }), 'error')
        } finally {
          setPicking(false)
        }
      }, [edit, showFlash])

      const reload = useCallback(async () => {
        setBusy(true)
        try {
          // Drop a poll that is still running so the forced pass starts now.
          if (inFlightRef.current && requestRef.current !== null) requestRef.current.abort()
          for (let attempt = 0; attempt < 40 && inFlightRef.current; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
          await refresh(true)
        } finally {
          setBusy(false)
        }
      }, [refresh])

      const info = view.info
      const file = info?.entry ?? 'content/panel.tsx'
      const syncing = info?.syncing !== null && info?.syncing !== undefined
      let tone = 'idle'
      if (view.phase === 'ready') tone = 'ok'
      if (view.notice !== null) tone = view.notice.kind === 'network' ? 'warn' : 'error'
      if (view.phase === 'crashed') tone = 'error'
      if (syncing) tone = 'idle'
      if (flash !== null) tone = flash.tone
      let note = t('loading')
      if (flash !== null) note = flash.text
      else if (syncing) note = t('syncing')
      else if (view.notice !== null && view.notice.kind === 'network') note = t('networkFailed')
      else if (view.phase === 'ready' && view.updatedAt !== null) note = t('updated', { time: clockOf(view.updatedAt) })
      else if (view.phase === 'crashed') note = t('runtimeFailed')
      else if (view.phase === 'stale') note = t('staleNote')
      else if (view.phase === 'failed') note = view.notice?.title ?? t('waiting')
      else if (view.phase === 'offline') note = t('networkFailed')

      // A crashed component reports up so the status bar stops claiming success.
      const onCrash = useCallback(() => {
        setView((previous) => (previous.phase === 'crashed' ? previous : { ...previous, phase: 'crashed' }))
      }, [])

      let body
      if (view.build !== null) {
        const Component = view.build.Component
        body = h(PanelBoundary, { key: view.build.generation, file, t, onCrash },
          view.build.css === '' ? null : h('style', null, view.build.css),
          h(Component))
      } else if (view.notice !== null) {
        body = h(NoticeCard, {
          title: view.notice.title,
          message: view.notice.message,
          hint: view.notice.hint,
          action: h('button', { type: 'button', className: 'skpl-btn', onClick: reload, disabled: busy }, t('retry')),
        })
      } else {
        body = h('div', { className: 'skpl-fill' },
          h('div', { className: 'skpl-skeleton', role: 'status', 'aria-live': 'polite' },
            h('span', { 'aria-hidden': true }),
            h('span', { 'aria-hidden': true }),
            h('span', { 'aria-hidden': true }),
            h('span', { className: 'skpl-sr' }, t('loading'))))
      }

      const banner = view.build !== null && view.notice !== null
        ? h('div', { className: 'skpl-panel', role: 'alert' },
          h('div', { className: 'skpl-panel-head' },
            h('span', null, view.notice.title),
            h('span', { className: 'skpl-panel-note' }, t('staleNote'))),
          h('pre', { className: 'skpl-pre' }, view.notice.message),
          view.notice.hint === null ? null : h('p', { className: 'skpl-hint' }, view.notice.hint))
        : null

      const source = info?.source ?? null
      const chipTitle = source === null || source === undefined
        ? t('source')
        : [
            source.kind === 'git' ? `${source.repo}${source.ref === '' ? '' : `#${source.ref}`}` : t('pathTip', { path: info?.contentDir ?? source.dir }),
            source.subdir === '' || source.subdir === undefined ? '' : t('subdirLabel') + ': ' + source.subdir,
            source.revision === null || source.revision === undefined ? '' : t('revision', { revision: source.revision }),
          ].filter((part) => part !== '').join('\n')

      const sheetEl = sheet === null ? null : h('div', { className: 'skpl-layer' },
        h('div', { className: 'skpl-veil', onClick: () => setSheet(null), 'aria-hidden': true }),
        h('div', {
          className: 'skpl-sheet',
          role: 'group',
          'aria-label': t('source'),
          onKeyDown: (event) => {
            if (event.key !== 'Escape') return
            event.stopPropagation()
            setSheet(null)
          },
        },
          h('div', { className: 'skpl-sheet-title' }, t('source')),
          h(React.Fragment, null,
          h('div', { className: 'skpl-toggle' },
            h('button', {
              type: 'button', className: 'skpl-seg', 'aria-pressed': sheet.kind === 'local',
              onClick: () => edit('kind', 'local'),
            }, t('sourceLocal')),
            h('button', {
              type: 'button', className: 'skpl-seg', 'aria-pressed': sheet.kind === 'git',
              onClick: () => edit('kind', 'git'),
            }, t('sourceGit'))),
          sheet.kind === 'local'
            ? h('div', { className: 'skpl-field' },
              h('label', { htmlFor: 'skpl-dir' }, t('dirLabel')),
              h('div', { className: 'skpl-row' },
                h('input', {
                  id: 'skpl-dir', className: 'skpl-input skpl-grow', value: sheet.dir, spellCheck: false,
                  placeholder: 'content',
                  onChange: (event) => edit('dir', event.target.value),
                }),
                h('button', {
                  type: 'button',
                  className: 'skpl-btn skpl-browse',
                  onClick: pickDir,
                  disabled: !pickerReady || picking || action !== null,
                  title: pickerReady ? t('browse') : t('browseUnavailable'),
                  'aria-label': t('browse'),
                }, h(FolderGlyph, null), picking ? t('picking') : t('browse'))))
            : h(React.Fragment, null,
              h('div', { className: 'skpl-field' },
                h('label', { htmlFor: 'skpl-repo' }, t('repoLabel')),
                h('input', {
                  id: 'skpl-repo', className: 'skpl-input', value: sheet.repo, spellCheck: false,
                  placeholder: 'https://github.com/owner/repo.git',
                  onChange: (event) => edit('repo', event.target.value),
                })),
              h('div', { className: 'skpl-row' },
                h('div', { className: 'skpl-field skpl-grow' },
                  h('label', { htmlFor: 'skpl-ref' }, t('refLabel')),
                  h('input', {
                    id: 'skpl-ref', className: 'skpl-input', value: sheet.ref, spellCheck: false, placeholder: 'main',
                    onChange: (event) => edit('ref', event.target.value),
                  })),
                h('div', { className: 'skpl-field skpl-grow' },
                  h('label', { htmlFor: 'skpl-subdir' }, t('subdirLabel')),
                  h('input', {
                    id: 'skpl-subdir', className: 'skpl-input', value: sheet.subdir, spellCheck: false, placeholder: 'apps/demo',
                    onChange: (event) => edit('subdir', event.target.value),
                  })))),
          h('div', { className: 'skpl-field' },
            h('label', { htmlFor: 'skpl-install' }, t('installLabel')),
            h('select', {
              id: 'skpl-install', className: 'skpl-input', value: sheet.install,
              onChange: (event) => edit('install', event.target.value),
            },
              h('option', { value: 'auto' }, t('installAuto')),
              h('option', { value: 'never' }, t('installNever')))),
          h('p', { className: 'skpl-sheet-hint' }, t('sourceHint')),
          h('div', { className: 'skpl-sheet-foot' },
            h('button', {
              type: 'button', className: 'skpl-btn skpl-btn-primary', onClick: applySource,
              disabled: action !== null || (sheet.kind === 'git' && sheet.repo.trim() === ''),
            }, action === 'apply' ? t('applying') : t('apply')),
            h('button', {
              type: 'button', className: 'skpl-btn', onClick: resetSource, disabled: action !== null,
            }, t('resetSource')),
            h('button', {
              type: 'button', className: 'skpl-btn', onClick: () => setSheet(null), disabled: action !== null,
            }, t('cancel'))))))

      return h('div', { className: 'skpl-page' },
        h('style', null, CSS),
        h('div', { className: 'skpl-bar' },
          h('span', { className: 'skpl-dot', 'data-tone': tone, 'aria-hidden': true }),
          h('button', {
            type: 'button',
            className: 'skpl-src',
            onClick: openSheet,
            title: chipTitle,
            'aria-expanded': sheet !== null,
            'aria-label': t('source'),
          },
            h(SourceGlyph, null),
            h('span', { className: 'skpl-src-text' }, sourceLabel(source, t))),
          h('span', { className: 'skpl-note', role: 'status', 'aria-live': 'polite' }, note),
          h('span', { className: 'skpl-actions' },
            h('button', {
              type: 'button', className: 'skpl-btn', onClick: syncNow,
              disabled: action !== null || busy, title: t('sync'),
            }, action === 'sync' ? t('syncingButton') : t('sync')),
            h('button', {
              type: 'button', className: 'skpl-btn skpl-btn-primary', onClick: reload,
              disabled: busy || action !== null, title: t('reload'),
            }, busy ? t('rebuilding') : t('reload')))),
        h('div', { className: 'skpl-body' }, body),
        banner,
        sheetEl)
    }

    function substitute(template, values) {
      if (typeof template !== 'string') return ''
      if (values === null || values === undefined) return template
      return template.replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'skill-platform: dictionaries')
        // Optional: a composition without the workspace UI keeps the text field only.
        ctx.inject(['uiWorkspace'], (scope) => {
          scope.effect(() => {
            pickDirectory = () => scope.uiWorkspace.pickDirectory()
            return () => { pickDirectory = null }
          }, 'skill-platform: directory picker')
        })
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, SkillPlatformPage))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: ENTRY_ORDER,
          locale: NS,
          label: () => ctx.locale.bind(NS)('entry'),
        }, PlatformGlyph))
      },
    }
  },
})
