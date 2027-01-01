/**
 * Where the panel content comes from, and what it needs to build.
 *
 * A source is either one local directory or a Git repository this plugin clones
 * into its own sandbox directory. Both share two dependency steps: the project's
 * own `package.json` (installed on sync), and packages a component imports but
 * nobody installed (installed into a resolution root that esbuild reads through
 * `nodePaths`, so the user's project files stay untouched).
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const SANDBOX_DIR = '.skill-platform'
const STATE_FILE = 'source.json'
const REPO_DIR = 'repos'
const DEPS_DIR = 'deps'
const GIT_TIMEOUT = 120_000
const INSTALL_TIMEOUT = 300_000
const MAX_BUFFER = 4 * 1024 * 1024
const INSTALL_POLICIES = new Set(['auto', 'never'])
/** Bare specifiers that the page itself provides; never installed or bundled. */
const PROVIDED_PACKAGES = new Set(['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime', '@tanstack/react-virtual'])

/** Fixed vocabulary for one source description. */
export const DEFAULT_SOURCE = { kind: 'local', dir: 'content', repo: '', ref: '', subdir: '', install: 'auto' }

/**
 * Sandbox paths for one installed plugin directory.
 * @param pluginDir - the installed package directory (may be replaced on update).
 * @param stateRoot - persistent state directory; defaults to the package directory.
 */
export function projectPaths(pluginDir, stateRoot = join(pluginDir, SANDBOX_DIR)) {
  const root = resolve(stateRoot)
  return {
    root,
    stateFile: join(root, STATE_FILE),
    repos: join(root, REPO_DIR),
    deps: join(root, DEPS_DIR),
    depsManifest: join(root, DEPS_DIR, 'package.json'),
    depsRoot: join(root, DEPS_DIR, 'node_modules'),
  }
}

/**
 * Copy the small state files from the legacy in-package sandbox once, so an
 * existing source override and installed-skill list survive the move to the
 * profile state directory. Checkouts and installed dependencies are caches and
 * are rebuilt on demand, not copied.
 * @param pluginDir - the package directory that may hold a legacy sandbox.
 * @param paths - the new sandbox paths.
 * @returns the names of the legacy files that were copied.
 */
export function migrateLegacyState(pluginDir, paths) {
  const legacy = join(pluginDir, SANDBOX_DIR)
  if (resolve(legacy) === paths.root) return []
  const copied = []
  for (const name of ['source.json', 'skills.json']) {
    const from = join(legacy, name)
    const to = join(paths.root, name)
    if (!existsSync(from) || existsSync(to)) continue
    mkdirSync(paths.root, { recursive: true })
    copyFileSync(from, to)
    copied.push(name)
  }
  return copied
}

/**
 * Merge a raw source object over the defaults, refusing values the panel cannot honor.
 * @param raw - the untrusted object from the patch config or the state file.
 * @param fallback - values used for absent fields.
 * @returns a complete source description with only known fields.
 */
export function normalizeSource(raw, fallback = DEFAULT_SOURCE) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const kind = input.kind === 'git' ? 'git' : 'local'
  const install = INSTALL_POLICIES.has(input.install) ? input.install : fallback.install
  const text = (value, otherwise) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : otherwise)
  return {
    kind,
    // `dir` only means something to a local source; a repository source is
    // rooted at its checkout and must not carry a stale local path around.
    dir: kind === 'local' ? text(input.dir, fallback.dir) : '',
    repo: text(input.repo, kind === 'git' ? fallback.repo : ''),
    ref: text(input.ref, ''),
    subdir: text(input.subdir, ''),
    install: INSTALL_POLICIES.has(install) ? install : 'auto',
  }
}

/** Read the panel's own source override; a missing or malformed file means no override. */
export async function readSourceState(paths) {
  try {
    const parsed = JSON.parse(await readFile(paths.stateFile, 'utf8'))
    const source = parsed?.source
    if (source === null || source === undefined || typeof source !== 'object') return null
    return normalizeSource(source)
  } catch (error) {
    return null
  }
}

/** Persist a source override, or clear it when null. */
export async function writeSourceState(paths, source) {
  await mkdir(paths.root, { recursive: true })
  if (source === null) {
    await writeFile(paths.stateFile, `${JSON.stringify({ source: null }, null, 2)}\n`, 'utf8')
    return
  }
  await writeFile(paths.stateFile, `${JSON.stringify({ source }, null, 2)}\n`, 'utf8')
}

/** A short, filesystem-safe directory name for one repository and ref. */
export function checkoutName(source) {
  const hash = createHash('sha1').update(`${source.repo}\u0000${source.ref}`).digest('hex').slice(0, 12)
  const slug = source.repo.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(-40)
  return `${slug === '' ? 'repo' : slug}-${hash}`
}

/** The directory holding the checked-out content for one repository source. */
export function checkoutDir(paths, source) {
  return join(paths.repos, checkoutName(source))
}

/** Whether this checkout already holds a working tree to read from. */
export function checkoutReady(dir) {
  return existsSync(join(dir, '.git')) || existsSync(join(dir, 'HEAD'))
}

/** The directory the panel reads: the local directory, or one path inside the checkout. */
export function contentDirOf(pluginDir, paths, source) {
  if (source.kind === 'local') return resolve(pluginDir, source.dir)
  const base = checkoutDir(paths, source)
  return source.subdir === '' ? base : resolve(base, source.subdir)
}

/**
 * A human-facing summary of the source, used by the panel's status bar and its
 * source form. It carries the normalized fields so the form can round-trip them.
 */
export function describeSource(source, revision) {
  const spec = {
    kind: source.kind,
    dir: source.dir,
    repo: source.repo,
    ref: source.ref,
    subdir: source.subdir,
    install: source.install,
  }
  if (source.kind === 'local') return { ...spec, label: `local:${source.dir}`, detail: source.dir, revision: null }
  const where = source.ref === '' ? source.repo : `${source.repo}#${source.ref}`
  return {
    ...spec,
    label: source.subdir === '' ? where : `${where} / ${source.subdir}`,
    detail: where,
    revision: revision === null || revision === undefined ? null : String(revision).slice(0, 7),
  }
}

/**
 * Clone or refresh one repository checkout.
 * @param source - a normalized repository source.
 * @param paths - the plugin's sandbox paths.
 * @param options - `refresh: false` only ensures a checkout exists.
 * @returns the checkout directory and revision, or the reason it failed.
 */
export async function syncCheckout(source, paths, options = {}) {
  const refresh = options.refresh !== false
  const dir = checkoutDir(paths, source)
  await mkdir(paths.repos, { recursive: true })
  try {
    if (!checkoutReady(dir)) {
      const args = ['clone', '--depth', '1']
      if (source.ref !== '') args.push('--branch', source.ref)
      args.push(source.repo, dir)
      const cloned = await git(args, paths.repos)
      if (!cloned.ok) return { ok: false, message: cloned.message }
    } else if (refresh) {
      const target = source.ref === '' ? 'HEAD' : source.ref
      const fetched = await git(['-C', dir, 'fetch', '--depth', '1', 'origin', target], paths.repos)
      if (!fetched.ok) return { ok: false, message: fetched.message }
      const reset = await git(['-C', dir, 'reset', '--hard', 'FETCH_HEAD'], paths.repos)
      if (!reset.ok) return { ok: false, message: reset.message }
    }
    const revision = await git(['-C', dir, 'rev-parse', '--short', 'HEAD'], paths.repos)
    return { ok: true, dir, revision: revision.ok ? revision.stdout.trim() : null, message: refresh ? 'updated' : 'cloned' }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Install a project's declared dependencies when its manifest or lockfile changed.
 * @param dir - the project directory holding `package.json`.
 * @param memory - a Map keyed by directory, holding the manifest stamp already installed.
 * @returns whether an install ran, and why it failed.
 */
export async function ensureProjectDependencies(dir, memory) {
  const manifest = join(dir, 'package.json')
  if (!existsSync(manifest)) return { ok: true, installed: false, message: null }
  let stamp
  try {
    const parts = [await readFile(manifest, 'utf8')]
    for (const lock of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']) {
      const file = join(dir, lock)
      if (existsSync(file)) parts.push(await readFile(file, 'utf8'))
    }
    stamp = createHash('sha1').update(parts.join('\u0000')).digest('hex')
  } catch (error) {
    return { ok: true, installed: false, message: null }
  }
  if (memory.get(dir) === stamp) return { ok: true, installed: false, message: null }
  const dependencies = Object.keys(readManifestDependencies(await readFile(manifest, 'utf8')))
  if (dependencies.length === 0) {
    memory.set(dir, stamp)
    return { ok: true, installed: false, message: null }
  }
  const run = await npm(['install', '--no-audit', '--no-fund', '--loglevel', 'error'], dir)
  if (!run.ok) return { ok: false, installed: false, message: run.message }
  memory.set(dir, stamp)
  return { ok: true, installed: true, message: `installed ${dependencies.length} dependencies` }
}

/**
 * Install packages into the plugin's extra resolution root, which esbuild reads
 * through `nodePaths`. The user's own project files are never modified.
 * @param paths - the plugin's sandbox paths.
 * @param names - bare package specifiers to install.
 */
export async function installPackages(paths, names) {
  const wanted = names.filter((name) => !PROVIDED_PACKAGES.has(name) && !name.startsWith('@deepseek-ai/'))
  if (wanted.length === 0) return { ok: true, installed: [], message: null }
  await mkdir(paths.deps, { recursive: true })
  if (!existsSync(paths.depsManifest)) {
    await writeFile(paths.depsManifest, `${JSON.stringify({ name: 'skill-platform-deps', private: true, version: '1.0.0' }, null, 2)}\n`, 'utf8')
  }
  const run = await npm(['install', '--no-audit', '--no-fund', '--loglevel', 'error', '--save', ...wanted], paths.deps)
  if (!run.ok) return { ok: false, installed: [], message: run.message }
  return { ok: true, installed: wanted, message: `installed ${wanted.join(', ')}` }
}

/** Package names esbuild reported as unresolved, in first-seen order. */
export function missingPackages(error) {
  const items = Array.isArray(error?.errors) ? error.errors : []
  const found = []
  for (const item of items) {
    const texts = [item?.text, ...(Array.isArray(item?.notes) ? item.notes.map((note) => note?.text) : [])]
    for (const text of texts) {
      if (typeof text !== 'string') continue
      const match = /Could not resolve "([^"]+)"/.exec(text)
      if (match === null) continue
      const name = packageNameOf(match[1])
      if (name !== null && !PROVIDED_PACKAGES.has(name) && !found.includes(name)) found.push(name)
    }
  }
  return found
}

/** The installable package behind one import specifier, or null for a relative path. */
export function packageNameOf(specifier) {
  if (typeof specifier !== 'string' || specifier === '') return null
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('\u0000')) return null
  const parts = specifier.split('/')
  if (specifier.startsWith('@')) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null
  return parts[0]
}

function readManifestDependencies(text) {
  try {
    const parsed = JSON.parse(text)
    return {
      ...(parsed?.dependencies ?? {}),
      ...(parsed?.optionalDependencies ?? {}),
      ...(parsed?.peerDependencies ?? {}),
    }
  } catch (error) {
    return {}
  }
}

function git(args, cwd) {
  return run('git', args, cwd)
}

function npm(args, cwd) {
  return run(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, cwd)
}

function run(command, args, cwd) {
  return new Promise((resolvePromise) => {
    execFile(command, args, {
      cwd,
      timeout: command === 'git' ? GIT_TIMEOUT : INSTALL_TIMEOUT,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_ASKPASS: process.env.GIT_ASKPASS ?? 'echo',
        npm_config_yes: 'true',
        npm_config_fund: 'false',
        npm_config_audit: 'false',
      },
    }, (error, stdout, stderr) => {
      if (error === null) {
        resolvePromise({ ok: true, stdout: String(stdout), stderr: String(stderr) })
        return
      }
      const detail = String(stderr).trim() || String(stdout).trim() || (error instanceof Error ? error.message : String(error))
      resolvePromise({ ok: false, stdout: String(stdout), stderr: String(stderr), message: tail(detail) })
    })
  })
}

/** Keep the last few lines of a tool's output: those name the cause. */
function tail(text, lines = 6) {
  const parts = String(text).split('\n').map((line) => line.trimEnd()).filter((line) => line !== '')
  return parts.slice(-lines).join('\n')
}
