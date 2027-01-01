/**
 * Host-side checks without a browser: bundling, dependency resolution through
 * the plugin's extra root, source descriptions, and Git checkouts.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildProject, panelBody } from '../index.js'
import {
  checkoutDir,
  checkoutReady,
  contentDirOf,
  describeSource,
  migrateLegacyState,
  missingPackages,
  normalizeSource,
  packageNameOf,
  projectPaths,
  readSourceState,
  syncCheckout,
  writeSourceState,
} from '../source.js'
import { stateRootForProfile } from '../index.js'

const run = promisify(execFile)
const contentDir = fileURLToPath(new URL('../content/', import.meta.url))

function newCache() {
  return { signature: null, payload: null, building: null, text: null, textPayload: null }
}

function project(dir, extra = {}) {
  return { contentDir: dir, entry: 'panel.tsx', ...extra }
}

test('bundles the shipped content into a CommonJS bundle with styles', async () => {
  const payload = await buildProject(project(contentDir), newCache())
  assert.equal(payload.error, null)
  assert.equal(payload.entry, 'panel.tsx')
  assert.match(payload.js, /require\("react"\)/)
  assert.match(payload.js, /require\("react\/jsx-runtime"\)/)
  assert.match(payload.js, /SkillPanel/)
  assert.match(payload.css, /\.sp-shell/)
})

test('reuses the cached payload until the content changes', async () => {
  const cache = newCache()
  const first = await buildProject(project(contentDir), cache)
  const second = await buildProject(project(contentDir), cache)
  assert.equal(first, second)
})

test('reports compile errors with a file, line, and column', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-platform-test-'))
  try {
    await writeFile(join(dir, 'panel.tsx'), 'export default function Broken() { return <div> }\n')
    const payload = await buildProject(project(dir), newCache())
    assert.equal(payload.js, null)
    assert.match(payload.error.message, /panel\.tsx:\d+:\d+/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('finds a repository-style src/App.tsx entry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-platform-test-'))
  try {
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'App.tsx'), 'export default function App() { return <p>from src/App</p> }\n')
    const payload = await buildProject(project(dir), newCache())
    assert.equal(payload.error, null)
    assert.equal(payload.entry, 'src/App.tsx')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('reports a missing entry instead of throwing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-platform-test-'))
  try {
    const payload = await buildProject(project(dir), newCache())
    assert.equal(payload.js, null)
    assert.match(payload.error.message, /No panel entry/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('reports an unreadable content directory instead of throwing', async () => {
  const payload = await buildProject(project('/nonexistent-skill-platform'), newCache())
  assert.equal(payload.js, null)
  assert.match(payload.error.message, /Cannot read the content directory/)
})

test('answers a matching version with that version alone', async () => {
  const cache = newCache()
  const full = JSON.parse(await panelBody(project(contentDir), cache, null))
  const again = JSON.parse(await panelBody(project(contentDir), cache, full.version))
  assert.deepEqual(again, { version: full.version, unchanged: true })
  assert.ok(JSON.stringify(again).length < 120)
})

test('a changed file answers with a full body and a new version', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-platform-test-'))
  try {
    await writeFile(join(dir, 'panel.jsx'), 'export default function A() { return <p>one</p> }\n')
    const cache = newCache()
    const first = JSON.parse(await panelBody(project(dir, { entry: 'panel.jsx' }), cache, null))
    await writeFile(join(dir, 'panel.jsx'), 'export default function A() { return <p>two</p> }\n')
    const second = JSON.parse(await panelBody(project(dir, { entry: 'panel.jsx' }), cache, first.version))
    assert.equal(second.unchanged, undefined)
    assert.notEqual(second.version, first.version)
    assert.match(second.js, /two/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('resolves a third-party package from the plugin dependency root', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-platform-test-'))
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-deps-'))
  try {
    await writeFile(join(dir, 'panel.jsx'), "import fake from 'fake-dep'\nexport default function A() { return <p>{fake}</p> }\n")
    const paths = { depsRoot: join(sandbox, 'node_modules') }
    const missing = await buildProject(project(dir, { entry: 'panel.jsx' }), newCache(), { paths, install: 'never' })
    assert.match(missing.error.message, /Could not resolve "fake-dep"/)
    assert.deepEqual(missingPackages({ errors: [{ text: 'Could not resolve "fake-dep"' }] }), ['fake-dep'])

    const pkg = join(paths.depsRoot, 'fake-dep')
    await mkdir(pkg, { recursive: true })
    await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'fake-dep', version: '1.0.0', main: 'index.js' }))
    await writeFile(join(pkg, 'index.js'), "module.exports = 'FAKE_DEP_VALUE'\n")

    const payload = await buildProject(project(dir, { entry: 'panel.jsx' }), newCache(), { paths, install: 'never' })
    assert.equal(payload.error, null)
    assert.match(payload.js, /FAKE_DEP_VALUE/)
  } finally {
    await rm(dir, { recursive: true, force: true })
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('installs a missing package automatically and rebuilds once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-platform-test-'))
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-deps-'))
  try {
    await writeFile(join(dir, 'panel.jsx'), "import dayjs from 'dayjs'\nexport default function A() { return <p>{dayjs('2020-01-01').format('YYYY')}</p> }\n")
    const paths = {
      deps: sandbox,
      depsManifest: join(sandbox, 'package.json'),
      depsRoot: join(sandbox, 'node_modules'),
    }
    const attempted = new Set()
    const payload = await buildProject(project(dir, { entry: 'panel.jsx' }), newCache(), { paths, install: 'auto', attempted })
    assert.equal(payload.error, null)
    assert.deepEqual(payload.installed, ['dayjs'])
    assert.ok(attempted.has('dayjs'))
    assert.match(payload.js, /dayjs/)
  } finally {
    await rm(dir, { recursive: true, force: true })
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('normalizes source descriptions and package names', () => {
  assert.deepEqual(normalizeSource({ kind: 'git', repo: '  https://example.com/a.git ', ref: 'main', subdir: 'app' }), {
    kind: 'git', dir: '', repo: 'https://example.com/a.git', ref: 'main', subdir: 'app', install: 'auto',
  })
  assert.equal(normalizeSource({ kind: 'nope' }).kind, 'local')
  assert.equal(normalizeSource({ kind: 'git', install: 'always' }).install, 'auto')
  assert.equal(packageNameOf('@scope/pkg/sub'), '@scope/pkg')
  assert.equal(packageNameOf('./local'), null)
  assert.equal(packageNameOf('dayjs'), 'dayjs')
  assert.deepEqual(describeSource(normalizeSource({ kind: 'git', repo: 'r', ref: 'dev' }), 'abcdef1234').revision, 'abcdef1')
})

test('keeps state under the profile directory and migrates the legacy sandbox', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-platform-state-move-'))
  try {
    const pluginDir = join(root, 'plugin')
    const stateRoot = join(root, 'profile', '.skill-platform')
    await mkdir(join(pluginDir, '.skill-platform'), { recursive: true })
    await writeFile(join(pluginDir, '.skill-platform', 'source.json'), JSON.stringify({ source: { kind: 'git', repo: 'r' } }))
    await writeFile(join(pluginDir, '.skill-platform', 'skills.json'), JSON.stringify({ installed: ['a'] }))

    const paths = projectPaths(pluginDir, stateRoot)
    assert.equal(paths.root, stateRoot)
    assert.deepEqual(migrateLegacyState(pluginDir, paths), ['source.json', 'skills.json'])
    assert.equal(await readFile(paths.stateFile, 'utf8'), JSON.stringify({ source: { kind: 'git', repo: 'r' } }))
    assert.equal(await readFile(join(paths.root, 'skills.json'), 'utf8'), JSON.stringify({ installed: ['a'] }))

    // A newer state file always wins; migration runs only for missing files.
    await writeFile(paths.stateFile, '{"source":null}')
    assert.deepEqual(migrateLegacyState(pluginDir, paths), [])
    assert.equal(await readFile(paths.stateFile, 'utf8'), '{"source":null}')

    assert.equal(stateRootForProfile(pluginDir, { dir: join(root, 'profile') }), stateRoot)
    assert.equal(stateRootForProfile(pluginDir, undefined), join(pluginDir, '.skill-platform'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('persists and clears a source override', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-platform-state-'))
  try {
    const paths = projectPaths(root)
    assert.equal(await readSourceState(paths), null)
    await writeSourceState(paths, normalizeSource({ kind: 'git', repo: 'git@example.com:a/b.git', ref: 'main' }))
    const stored = await readSourceState(paths)
    assert.equal(stored.kind, 'git')
    assert.equal(stored.repo, 'git@example.com:a/b.git')
    const stateFile = JSON.parse(await readFile(paths.stateFile, 'utf8'))
    assert.equal(stateFile.source.ref, 'main')
    await writeSourceState(paths, null)
    assert.equal(await readSourceState(paths), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('clones, reads, and refreshes a Git checkout', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'skill-platform-git-'))
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-sandbox-'))
  const identity = ['-c', 'user.email=test@example.com', '-c', 'user.name=Test']
  try {
    const repo = join(workspace, 'repo')
    await mkdir(join(repo, 'app'), { recursive: true })
    await run('git', ['init', '-b', 'main', repo])
    await writeFile(join(repo, 'app', 'panel.jsx'), 'export default function A() { return <p>first</p> }\n')
    await run('git', ['-C', repo, ...identity, 'add', '.'])
    await run('git', ['-C', repo, ...identity, 'commit', '-m', 'first'])

    const paths = projectPaths(join(sandbox, 'plugin'))
    const source = normalizeSource({ kind: 'git', repo, ref: 'main', subdir: 'app' })
    const first = await syncCheckout(source, paths, { refresh: false })
    assert.equal(first.ok, true)
    assert.equal(checkoutReady(checkoutDir(paths, source)), true)
    assert.equal(await readFile(join(contentDirOf(join(sandbox, 'plugin'), paths, source), 'panel.jsx'), 'utf8'), 'export default function A() { return <p>first</p> }\n')

    await writeFile(join(repo, 'app', 'panel.jsx'), 'export default function A() { return <p>second</p> }\n')
    await run('git', ['-C', repo, ...identity, 'commit', '-am', 'second'])
    const refreshed = await syncCheckout(source, paths, { refresh: true })
    assert.equal(refreshed.ok, true)
    assert.notEqual(refreshed.revision, first.revision)
    assert.equal(await readFile(join(contentDirOf(join(sandbox, 'plugin'), paths, source), 'panel.jsx'), 'utf8'), 'export default function A() { return <p>second</p> }\n')
  } finally {
    await rm(workspace, { recursive: true, force: true })
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('reports a Git failure instead of throwing', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-sandbox-'))
  try {
    const paths = projectPaths(join(sandbox, 'plugin'))
    const source = normalizeSource({ kind: 'git', repo: join(sandbox, 'missing-repo'), ref: 'main' })
    const result = await syncCheckout(source, paths, { refresh: false })
    assert.equal(result.ok, false)
    assert.equal(typeof result.message, 'string')
    assert.ok(result.message.length > 0)
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('parses JSX inside the project\'s .js files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skill-platform-test-'))
  try {
    await writeFile(join(dir, 'panel.js'), "export default function A({ n }) { return <p>jsx in js {n}</p> }\n")
    const payload = await buildProject({ contentDir: dir, entry: 'panel.js' }, newCache())
    assert.equal(payload.error, null)
    assert.match(payload.js, /jsx in js/)
    // Installed packages keep their plain-JavaScript loader.
    const dependency = join(dir, 'node_modules', 'plain-dep')
    await mkdir(dependency, { recursive: true })
    await writeFile(join(dependency, 'package.json'), JSON.stringify({ name: 'plain-dep', version: '1.0.0', main: 'index.js' }))
    await writeFile(join(dependency, 'index.js'), 'const shifted = 1 << 3\nmodule.exports = String(shifted)\n')
    await writeFile(join(dir, 'panel.js'), "import value from 'plain-dep'\nexport default function A() { return <p>{value}</p> }\n")
    const withDep = await buildProject({ contentDir: dir, entry: 'panel.js' }, newCache())
    assert.equal(withDep.error, null)
    assert.match(withDep.js, /plain-dep/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
