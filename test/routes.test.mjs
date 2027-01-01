/**
 * End-to-end Host checks through the platform operations the routes call:
 * reading content, syncing, and switching the source between a local directory
 * and a Git checkout.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPlatform } from '../index.js'

const run = promisify(execFile)
const contentDir = fileURLToPath(new URL('../content/', import.meta.url))
const identity = ['-c', 'user.email=test@example.com', '-c', 'user.name=Test']

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'skill-platform-routes-'))
  const pluginDir = join(root, 'plugin')
  await mkdir(pluginDir, { recursive: true })
  return { root, pluginDir, dispose: () => rm(root, { recursive: true, force: true }) }
}

/** Poll the panel read until it stops reporting a sync in progress. */
async function settle(platform, attempts = 40) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const payload = JSON.parse(await platform.read(null))
    if (payload.syncing === undefined) return payload
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('the platform never finished syncing')
}

test('reads local content, reports changes, and syncs', async () => {
  const sandbox = await workspace()
  try {
    const platform = createPlatform({ pluginDir: sandbox.pluginDir, config: { source: { kind: 'local', dir: 'content' } } })
    await mkdir(join(sandbox.pluginDir, 'content'), { recursive: true })
    await writeFile(join(sandbox.pluginDir, 'content', 'panel.jsx'), 'export default function A() { return <p>local one</p> }\n')

    const first = JSON.parse(await platform.read(null))
    assert.equal(first.error, null)
    assert.match(first.js, /local one/)
    assert.equal(first.source.kind, 'local')

    const unchanged = JSON.parse(await platform.read(first.version))
    assert.equal(unchanged.unchanged, true)

    await writeFile(join(sandbox.pluginDir, 'content', 'panel.jsx'), 'export default function A() { return <p>local two</p> }\n')
    const second = JSON.parse(await platform.read(first.version))
    assert.notEqual(second.version, first.version)
    assert.match(second.js, /local two/)

    const synced = await platform.sync({ sync: true })
    assert.equal(synced.ok, true)
    assert.match(synced.message, /local content/)
    assert.equal(synced.source.kind, 'local')
  } finally {
    await sandbox.dispose()
  }
})

test('switches to a Git repository, renders it, and resets to the defaults', async () => {
  const sandbox = await workspace()
  try {
    const repo = join(sandbox.root, 'repo')
    await mkdir(join(repo, 'app'), { recursive: true })
    await run('git', ['init', '-b', 'main', repo])
    await writeFile(join(repo, 'app', 'panel.jsx'), 'export default function A() { return <p>from repository</p> }\n')
    await run('git', ['-C', repo, ...identity, 'add', '.'])
    await run('git', ['-C', repo, ...identity, 'commit', '-m', 'first'])

    const platform = createPlatform({ pluginDir: sandbox.pluginDir, config: { source: { kind: 'local', dir: 'content' } } })
    await mkdir(join(sandbox.pluginDir, 'content'), { recursive: true })
    await writeFile(join(sandbox.pluginDir, 'content', 'panel.jsx'), 'export default function A() { return <p>local</p> }\n')

    const applied = await platform.configure({ source: { kind: 'git', repo, ref: 'main', subdir: 'app', install: 'never' } })
    assert.equal(applied.ok, true, applied.message)
    assert.equal(applied.source.kind, 'git')

    const payload = await settle(platform)
    assert.equal(payload.error, null)
    assert.match(payload.js, /from repository/)
    assert.equal(payload.source.kind, 'git')
    assert.equal(payload.entry, 'panel.jsx')

    const commit = (await run('git', ['-C', repo, 'rev-parse', '--short', 'HEAD'])).stdout.trim()
    await writeFile(join(repo, 'app', 'panel.jsx'), 'export default function A() { return <p>second commit</p> }\n')
    await run('git', ['-C', repo, ...identity, 'commit', '-am', 'second'])

    // A plain read does not pull; Sync does.
    const stale = JSON.parse(await platform.read(payload.version))
    assert.equal(stale.unchanged, true)

    const synced = await platform.sync({ sync: true })
    assert.equal(synced.ok, true, synced.message)
    assert.notEqual(synced.revision, commit)
    const refreshed = await settle(platform)
    assert.match(refreshed.js, /second commit/)

    const reset = await platform.configure({ reset: true })
    assert.equal(reset.ok, true)
    const back = await settle(platform)
    assert.equal(back.source.kind, 'local')
    assert.match(back.js, /local/)
  } finally {
    await sandbox.dispose()
  }
})

test('refuses a Git source without a repository and reports clone failures', async () => {
  const sandbox = await workspace()
  try {
    const platform = createPlatform({ pluginDir: sandbox.pluginDir, config: {} })
    const refused = await platform.configure({ source: { kind: 'git' } })
    assert.equal(refused.ok, false)
    assert.match(refused.message, /repository URL/)

    const missing = await platform.configure({ source: { kind: 'git', repo: join(sandbox.root, 'nope'), install: 'never' } })
    assert.equal(missing.ok, false)
    assert.ok(missing.message.length > 0)
  } finally {
    await sandbox.dispose()
  }
})

test('publishes the plugin content through the default config', async () => {
  const sandbox = await workspace()
  try {
    const platform = createPlatform({ pluginDir: contentDir.replace(/content\/$/, ''), config: {} })
    const payload = JSON.parse(await platform.read(null))
    assert.equal(payload.error, null)
    assert.equal(payload.entry, 'panel.tsx')
    // The plugin directory may carry a user's own source override; either way it
    // must resolve to this package's content directory.
    assert.equal(payload.source.kind, 'local')
    assert.equal(payload.contentDir.endsWith('/content') || payload.contentDir === contentDir.replace(/\/$/, ''), true)
  } finally {
    await sandbox.dispose()
  }
})

test('serves an absolute directory picked outside the plugin', async () => {
  const sandbox = await workspace()
  const outside = await mkdtemp(join(tmpdir(), 'skill-platform-outside-'))
  try {
    await writeFile(join(outside, 'panel.jsx'), 'export default function A() { return <p>picked elsewhere</p> }\n')
    const platform = createPlatform({ pluginDir: sandbox.pluginDir, config: {} })
    const applied = await platform.configure({ source: { kind: 'local', dir: outside } })
    assert.equal(applied.ok, true, applied.message)
    const payload = await settle(platform)
    assert.equal(payload.error, null)
    assert.match(payload.js, /picked elsewhere/)
    assert.equal(payload.source.dir, outside)
  } finally {
    await rm(outside, { recursive: true, force: true })
    await sandbox.dispose()
  }
})

test('keeps state outside the installed plugin directory', async () => {
  const sandbox = await workspace()
  const stateRoot = join(sandbox.root, 'profile', '.skill-platform')
  try {
    await mkdir(join(sandbox.pluginDir, 'content'), { recursive: true })
    await writeFile(join(sandbox.pluginDir, 'content', 'panel.jsx'), 'export default function A() { return <p>panel</p> }\n')
    const platform = createPlatform({
      pluginDir: sandbox.pluginDir,
      config: { source: { kind: 'local', dir: 'content' } },
      stateRoot,
    })
    await platform.configure({ source: { kind: 'local', dir: 'content' } })
    const stored = JSON.parse(await readFile(join(stateRoot, 'source.json'), 'utf8'))
    assert.equal(stored.source.kind, 'local')
    assert.equal(existsSync(join(sandbox.pluginDir, '.skill-platform')), false)
    assert.equal(platform.paths.root, stateRoot)
  } finally {
    await sandbox.dispose()
  }
})

test('installs a skill from the panel content and removes it again', async () => {
  const sandbox = await workspace()
  try {
    const content = join(sandbox.pluginDir, 'content')
    const dir = join(content, 'skill', 'hello-world')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), `---
name: hello-world
description: Greet in one line.
title: Hello World
icon: 👋
---

Say hello.
`)
    await writeFile(join(content, 'panel.jsx'), 'export default function A() { return <p>panel</p> }\n')

    const platform = createPlatform({ pluginDir: sandbox.pluginDir, config: { source: { kind: 'local', dir: 'content' } } })
    const live = new Map()
    await platform.attachSkills({
      register: (skill) => {
        live.set(skill.name, skill)
        return () => { live.delete(skill.name) }
      },
    })

    const before = await platform.listSkills()
    assert.deepEqual(before.rows.map((row) => [row.id, row.installed]), [['hello-world', false]])
    assert.equal(before.service, true)

    const on = await platform.setSkill({ id: 'hello-world', installed: true })
    assert.equal(on.ok, true, on.message)
    assert.equal(live.has('hello-world'), true)
    assert.equal(live.get('hello-world').content, '# Hello World (`hello-world`)\n\nSay hello.')
    assert.deepEqual(on.rows.filter((row) => row.installed).map((row) => row.id), ['hello-world'])

    const off = await platform.setSkill({ id: 'hello-world', installed: false })
    assert.equal(off.ok, true)
    assert.equal(live.has('hello-world'), false)

    const missingId = await platform.setSkill({})
    assert.equal(missingId.ok, false)
    assert.match(missingId.message, /id is required/)

    platform.detachSkills()
  } finally {
    await sandbox.dispose()
  }
})

test('keeps the skills install state across a platform restart', async () => {
  const sandbox = await workspace()
  try {
    const content = join(sandbox.pluginDir, 'content')
    await mkdir(join(content, 'skill', 'meeting-notes'), { recursive: true })
    await writeFile(join(content, 'skill', 'meeting-notes', 'SKILL.md'), `---
name: meeting-notes
description: Turn notes into minutes.
title: Meeting notes
---

Structure them.
`)
    await writeFile(join(content, 'panel.jsx'), 'export default function A() { return <p>panel</p> }\n')
    const config = { source: { kind: 'local', dir: 'content' } }

    const first = createPlatform({ pluginDir: sandbox.pluginDir, config })
    await first.attachSkills({ register: () => () => {} })
    await first.setSkill({ id: 'meeting-notes', installed: true })
    first.detachSkills()

    const second = createPlatform({ pluginDir: sandbox.pluginDir, config })
    const live = new Map()
    await second.attachSkills({
      register: (skill) => {
        live.set(skill.name, skill)
        return () => { live.delete(skill.name) }
      },
    })
    assert.equal(live.has('meeting-notes'), true)
    second.detachSkills()
    assert.equal(live.size, 0)
  } finally {
    await sandbox.dispose()
  }
})
