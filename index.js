/**
 * Host half of the SKILL platform bundle.
 *
 * The page's content is an ordinary React project: one local directory, or a Git
 * repository this plugin clones. This half resolves the source, bundles it with
 * esbuild (React comes from the page), installs what the project imports but
 * nobody installed, and serves the result over three authenticated routes.
 */
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_SOURCE,
  checkoutDir,
  checkoutReady,
  contentDirOf,
  describeSource,
  ensureProjectDependencies,
  installPackages,
  migrateLegacyState,
  missingPackages,
  normalizeSource,
  projectPaths,
  readSourceState,
  syncCheckout,
  writeSourceState,
} from './source.js'
import { createSkillManager, readSkillDeclarations, registrationOf, skillsDirOf } from './skill-store.js'

const ROUTE = '/skill-platform/api/panel'
const SYNC_ROUTE = '/skill-platform/api/sync'
const SOURCE_ROUTE = '/skill-platform/api/source'
const SKILLS_ROUTE = '/skill-platform/api/skills'
const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ENTRY = 'panel.tsx'
const ENTRY_CANDIDATES = [
  DEFAULT_ENTRY, 'panel.jsx', 'panel.js',
  'index.tsx', 'index.jsx', 'index.js',
  'src/panel.tsx', 'src/panel.jsx',
  'App.tsx', 'App.jsx',
  'src/App.tsx', 'src/App.jsx',
  'src/index.tsx', 'src/index.jsx',
]
const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', '.git', '.cache'])
const HASHED_SOURCE_LIMIT = 512 * 1024
const BODY_LIMIT = 64 * 1024
const ASSET_LOADERS = {
  '.png': 'dataurl',
  '.jpg': 'dataurl',
  '.jpeg': 'dataurl',
  '.gif': 'dataurl',
  '.webp': 'dataurl',
  '.svg': 'dataurl',
  '.woff': 'dataurl',
  '.woff2': 'dataurl',
  '.ttf': 'dataurl',
}
const REACT_EXTERNALS = ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client', '@tanstack/react-virtual']
/** The capability the Client hands to panel content; never bundled or installed. */
const PANEL_API = '@skill-platform/api'

/**
 * Register the routes that serve, refresh, and reconfigure the panel content.
 * The work itself lives in `createPlatform`, so it can be exercised directly.
 */
export function apply(ctx, config) {
  const platform = createPlatform({
    pluginDir: HERE,
    config,
    stateRoot: stateRootForProfile(HERE, ctx.get('profileContext')),
    logger: ctx.logger,
  })

  // The skill registry is optional: without it the panel still renders, and the
  // install switches report that no registry exists.
  ctx.inject(['skills'], (scope) => {
    scope.effect(() => {
      let disposed = false
      void platform.attachSkills(scope.skills).catch((error) => {
        ctx.logger?.warn?.('skill-platform: skills could not be restored: %s', describe(error))
      })
      return () => {
        if (disposed) return
        disposed = true
        platform.detachSkills()
      }
    }, 'skill-platform: skill registrations')
  })

  ctx.inject(['webServer'], (webCtx) => {
    const route = (path, respond, label) => webCtx.effect(
      () => webCtx.webServer.register({ kind: 'exact', path, auth: 'required', ...respond }),
      `skill-platform: ${label}`,
    )

    route(ROUTE, {
      resource: async (request) => jsonResponse(await platform.read(new URL(request.url).searchParams.get('since'))),
    }, 'panel route')

    route(SYNC_ROUTE, {
      handler: (request, response) => handleAction(request, response, (body) => platform.sync(body)),
    }, 'sync route')

    route(SOURCE_ROUTE, {
      handler: (request, response) => handleAction(request, response, (body) => platform.configure(body)),
    }, 'source route')

    // One path answers both: GET lists, POST toggles.
    route(SKILLS_ROUTE, {
      handler: (request, response) => {
        if (request.method === 'GET' || request.method === 'HEAD') {
          platform.listSkills()
            .then((value) => {
              response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              response.end(JSON.stringify(value))
            })
            .catch((error) => {
              response.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              response.end(JSON.stringify({ ok: false, message: describe(error) }))
            })
          return
        }
        handleAction(request, response, (body) => platform.setSkill(body))
      },
    }, 'skills route')
  })
}

/**
 * One plugin instance's working state: the resolved source, its sandbox paths,
 * and the build cache shared by every request.
 * @param options - the plugin directory and its Loader config.
 * @returns the operations the three routes call.
 */
export function createPlatform({ pluginDir, config, stateRoot, logger }) {
  const paths = projectPaths(pluginDir, stateRoot)
  try {
    migrateLegacyState(pluginDir, paths)
  } catch (error) {
    logger?.warn?.('skill-platform: legacy state could not be migrated: %s', describe(error))
  }
  const skills = createSkillManager({
    paths,
    resolveContentDir: async () => {
      const source = await activeSource(state, paths)
      if (source.kind === 'local') {
        const dir = contentDirOf(pluginDir, paths, source)
        return existsSync(dir) ? dir : null
      }
      const dir = contentDirOf(pluginDir, paths, source)
      return checkoutReady(checkoutDir(paths, source)) && existsSync(dir) ? dir : null
    },
  })
  const state = {
    entry: typeof config?.entry === 'string' && config.entry.trim() !== '' ? config.entry.trim() : DEFAULT_ENTRY,
    defaults: normalizeSource(config?.source ?? {}, DEFAULT_SOURCE),
    override: undefined,
    loading: null,
    sync: { promise: null, message: null, revision: null, installed: [] },
    build: { signature: null, payload: null, building: null, text: null, textPayload: null },
    projectInstalls: new Map(),
    attemptedPackages: new Set(),
  }

  return {
    paths,
    state,
    skills,
    /** Attach the Host skill registry; the manager installs whatever was left on. */
    attachSkills: (service) => skills.attach(service),
    /** Release every registration this plugin owns. */
    detachSkills: () => skills.detach(),
    /** The declared skills and whether each is installed. */
    listSkills: () => skills.rows(),
    /** Install or remove one skill. */
    setSkill: async (body) => {
      if (typeof body?.id !== 'string' || body.id === '') {
        const current = await skills.rows()
        return { ok: false, message: 'A skill id is required.', ...current }
      }
      const result = await skills.setEnabled(body.id, body.installed === true)
      const current = await skills.rows()
      return { ok: result.ok, message: result.message, ...current }
    },
    /** The panel's poll body: the bundled content, or the progress of a running sync. */
    read: (since) => panelPayload(state, paths, pluginDir, since),
    /** Clone or refresh the source, install its dependencies, and clear the build cache. */
    sync: (body) => synchronize(state, paths, pluginDir, { refresh: body?.sync === true }),
    /** Replace or clear the source override, then sync the new one. */
    configure: async (body) => {
      if (body?.reset === true) {
        await writeSourceState(paths, null)
        state.override = null
      } else {
        const next = normalizeSource(body?.source ?? {}, state.defaults)
        if (next.kind === 'git' && next.repo === '') {
          return { ok: false, message: 'A Git source needs a repository URL.', source: await activeSource(state, paths) }
        }
        await writeSourceState(paths, next)
        state.override = next
      }
      forgetBuilds(state)
      const synced = await synchronize(state, paths, pluginDir, { refresh: true })
      await skills.restore()
      return synced
    },
  }
}

/**
 * The persistent state directory for one profile. It lives beside the profile
 * (not inside the installed package), so updating or reinstalling the plugin
 * does not replace the source override, installed-skill record, or checkouts.
 * Without a profile (tests, custom compositions) it falls back to the package.
 * @param pluginDir - the installed package directory.
 * @param profile - the live `profileContext`, when the Harness was profile-launched.
 * @returns the absolute state directory for this profile.
 */
export function stateRootForProfile(pluginDir, profile) {
  const dir = profile?.dir
  return typeof dir === 'string' && dir !== '' ? join(dir, '.skill-platform') : join(pluginDir, '.skill-platform')
}

/** The project the panel should build, after resolving and preparing its source. */
async function panelPayload(state, paths, pluginDir, since) {
  const source = await activeSource(state, paths)
  const syncing = (message, revision) => JSON.stringify({
    version: 'syncing',
    syncing: { message },
    source: describeSource(source, revision),
  })
  if (state.sync.promise !== null) return syncing(state.sync.message ?? 'syncing the content source…', state.sync.revision)
  // A build in flight answers other polls immediately; its own caller still waits for the result.
  if (state.build.building !== null) return syncing('building the panel content…', state.sync.revision)
  if (source.kind === 'git' && !checkoutReady(checkoutDir(paths, source))) {
    // Nothing is checked out yet: start the clone and report progress on the next poll.
    void synchronize(state, paths, pluginDir, { refresh: false })
    return syncing('cloning the repository…', null)
  }
  const project = {
    contentDir: contentDirOf(pluginDir, paths, source),
    entry: state.entry,
    sourceKey: sourceKeyOf(source),
    revision: state.sync.revision,
    source: describeSource(source, state.sync.revision),
  }
  return panelBody(project, state.build, since, {
    paths,
    install: source.install,
    attempted: state.attemptedPackages,
  })
}

/** The effective source: the panel's own override when it has one, else the patch config. */
async function activeSource(state, paths) {
  if (state.override === undefined) {
    state.loading ??= readSourceState(paths).then((value) => {
      state.override = value
      state.loading = null
      return value
    })
    await state.loading
  }
  return state.override ?? state.defaults
}

/** Clone or refresh the source and install the project's declared dependencies. */
function synchronize(state, paths, pluginDir, options = {}) {
  if (state.sync.promise !== null) {
    return state.sync.promise.then((running) => ({ ...running, message: running.ok ? `${running.message} (already syncing)` : running.message }))
  }
  const started = runSync(state, paths, pluginDir, options)
    .finally(() => {
      if (state.sync.promise === started) {
        state.sync.promise = null
        state.sync.message = null
      }
    })
  state.sync.promise = started
  return started
}

async function runSync(state, paths, pluginDir, options) {
  const source = await activeSource(state, paths)
  const run = (async () => {
    let revision = state.sync.revision
    let message = 'local content is read from disk'
    let installed = []
    if (source.kind === 'git') {
      state.sync.message = options.refresh === false ? 'cloning the repository…' : 'syncing the repository…'
      const synced = await syncCheckout(source, paths, { refresh: options.refresh !== false })
      if (!synced.ok) return { ok: false, message: synced.message ?? 'git failed', revision, installed: [], source: describeSource(source, null) }
      revision = synced.revision
      message = `repository at ${revision ?? 'HEAD'}`
    }
    const contentDir = contentDirOf(pluginDir, paths, source)
    if (source.install !== 'never' && existsSync(contentDir)) {
      const deps = await ensureProjectDependencies(contentDir, state.projectInstalls)
      if (!deps.ok) return { ok: false, message: deps.message ?? 'dependency install failed', revision, installed: [], source: describeSource(source, revision) }
      installed = deps.installed ? ['project dependencies'] : []
      message = `${message}; ${deps.installed ? 'installed project dependencies' : 'dependencies up to date'}`
    }
    return { ok: true, message, revision, installed, source: describeSource(source, revision) }
  })()
  try {
    const result = await run
    state.sync.revision = result.revision ?? state.sync.revision
    if (result.ok) forgetBuilds(state)
    return result
  } finally {
    state.sync.message = null
  }
}

/**
 * The JSON body for one poll: an unchanged version answers with itself alone,
 * and a repeated body is served from cache.
 * @param project - the resolved content directory, entry, and source identity.
 * @param cache - this plugin instance's build cache.
 * @param since - the version the Client already rendered.
 * @param options - resolution paths, install policy, and attempted packages.
 * @returns the JSON text the Client reads.
 */
export async function panelBody(project, cache, since, options = {}) {
  const payload = await buildProject(project, cache, { ...options, since })
  if (payload.unchanged === true) return `{"version":${JSON.stringify(payload.version)},"unchanged":true}`
  if (cache.text !== null && cache.textPayload === payload) return cache.text
  const text = JSON.stringify(payload)
  cache.text = text
  cache.textPayload = payload
  return text
}

/**
 * Bundle one project, reusing and de-duplicating builds per content signature.
 * @param project - `contentDir`, `entry`, and optional `sourceKey`/`revision`/`source`.
 * @param cache - signature, last payload, and the in-flight build.
 * @param options - `since`, `paths` (extra resolution root), `install`, `attempted`.
 * @returns the payload the Client renders from.
 */
export async function buildProject(project, cache = emptyCache(), options = {}) {
  const since = typeof options.since === 'string' && options.since !== '' ? options.since : null
  let files
  try {
    files = await collectFiles(project.contentDir)
  } catch (error) {
    return failure(project, `Cannot read the content directory ${project.contentDir}: ${describe(error)}`, null, null, project.entry)
  }
  const signature = createHash('sha1')
    .update(`${project.sourceKey ?? project.contentDir}\u0000${project.revision ?? ''}\u0000${await signatureOf(project.contentDir, files)}`)
    .digest('hex')
  // The caller already holds this exact content: there is nothing to send back.
  if (since !== null && since === signature) return { version: signature, unchanged: true }
  if (cache.signature === signature && cache.payload !== null) return cache.payload
  if (cache.building !== null && cache.building.signature === signature) return cache.building.promise
  const building = { signature, promise: null }
  building.promise = renderProject(project, files, signature, options)
    .catch((error) => failure(project, describe(error), signature))
    .then((payload) => {
      cache.signature = signature
      cache.payload = payload
      return payload
    })
    .finally(() => {
      if (cache.building === building) cache.building = null
    })
  cache.building = building
  return building.promise
}

/** Bundle with esbuild, installing packages it cannot resolve and retrying once. */
async function renderProject(project, files, signature, options) {
  const entryPath = pickEntry(project, files)
  if (entryPath === null) {
    const looked = [project.entry, ...ENTRY_CANDIDATES.filter((name) => name !== project.entry)]
    return failure(project, `No panel entry found in ${project.contentDir}. Add ${project.entry}.`, signature,
      `Looked for ${looked.join(', ')}.`, project.entry)
  }
  let build
  try {
    ({ build } = await import('esbuild'))
  } catch (error) {
    return failure(project, `esbuild is not installed in the plugin directory (${HERE}).`, signature,
      `Run npm install in that directory, then reload the page. ${describe(error)}`, entryPath)
  }
  // Repositories often keep JSX in `.js` files (Create React App does). Parse the
  // project's own JavaScript as JSX, leaving installed packages on their own loader.
  const projectJsx = {
    name: 'skill-platform:jsx-in-project-js',
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /\.js$/ }, async (args) => {
        if (!isInside(project.contentDir, args.path)) return null
        try {
          return { contents: await readFile(args.path, 'utf8'), loader: 'jsx', resolveDir: dirname(args.path) }
        } catch (error) {
          return { errors: [{ text: describe(error) }] }
        }
      })
    },
  }
  const compile = () => build({
    absWorkingDir: project.contentDir,
    entryPoints: [resolve(project.contentDir, entryPath)],
    bundle: true,
    write: false,
    // An in-memory output directory: esbuild needs one to address a CSS artifact.
    outdir: resolve(project.contentDir, '.skill-platform-build'),
    format: 'cjs',
    platform: 'browser',
    target: ['es2020'],
    jsx: 'automatic',
    external: [...REACT_EXTERNALS, PANEL_API],
    nodePaths: options.paths === undefined ? [] : [options.paths.depsRoot],
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: ASSET_LOADERS,
    plugins: [projectJsx],
    logLevel: 'silent',
    charset: 'utf8',
    sourcemap: false,
  })

  let installed = []
  let result
  let failureError = null
  try {
    result = await compile()
  } catch (error) {
    failureError = error
    const missing = options.install === 'never' || options.paths === undefined ? [] : missingPackages(error)
    const wanted = missing.filter((name) => !(options.attempted?.has(name) ?? false))
    if (wanted.length > 0) {
      for (const name of wanted) options.attempted?.add(name)
      const install = await installPackages(options.paths, wanted)
      if (install.ok) {
        installed = install.installed
        try {
          result = await compile()
          failureError = null
        } catch (second) {
          failureError = second
        }
      }
    }
  }
  if (failureError !== null) return failure(project, formatBuildFailure(failureError), signature, null, entryPath)
  let js = null
  let css = ''
  for (const file of result.outputFiles ?? []) {
    if (file.path.endsWith('.js') || file.path.endsWith('.mjs') || file.path.endsWith('.cjs')) js = file.text
    else if (file.path.endsWith('.css')) css += `${file.text}\n`
  }
  if (js === null) return failure(project, 'esbuild produced no JavaScript output for the panel entry.', signature, null, entryPath)
  return {
    version: signature,
    entry: entryPath,
    contentDir: project.contentDir,
    source: project.source ?? null,
    revision: project.revision ?? null,
    builtAt: Date.now(),
    installed,
    js,
    css,
    error: null,
  }
}

function failure(project, message, version, hint = null, entry = null) {
  return {
    version: version ?? 'unreadable',
    entry: entry ?? project.entry,
    contentDir: project.contentDir,
    source: project.source ?? null,
    revision: project.revision ?? null,
    builtAt: Date.now(),
    installed: [],
    js: null,
    css: '',
    error: hint === null ? { message } : { message, hint },
  }
}

/** The configured entry, else the first conventional entry file the project has. */
function pickEntry(project, files) {
  const present = new Set(files.map((file) => file.path))
  const configured = normalizeRelative(project.entry)
  if (present.has(configured)) return configured
  for (const candidate of ENTRY_CANDIDATES) {
    if (present.has(candidate)) return candidate
  }
  return null
}

async function collectFiles(dir) {
  const found = []
  const walk = async (current) => {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP_DIRECTORIES.has(entry.name)) continue
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      if (!entry.isFile()) continue
      const info = await stat(full)
      found.push({ path: relative(dir, full).split(sep).join('/'), size: info.size, mtimeMs: info.mtimeMs })
    }
  }
  await walk(dir)
  found.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  return found
}

async function signatureOf(dir, files) {
  const hash = createHash('sha1')
  for (const file of files) {
    hash.update(`${file.path}\u0000${file.size}\u0000`)
    if (file.size <= HASHED_SOURCE_LIMIT) {
      try {
        hash.update(await readFile(join(dir, file.path)))
      } catch (error) {
        hash.update(`unreadable:${describe(error)}`)
      }
    } else {
      hash.update(`${file.mtimeMs}`)
    }
    hash.update('\u0001')
  }
  return hash.digest('hex')
}

function formatBuildFailure(error) {
  const items = Array.isArray(error?.errors) ? error.errors : []
  if (items.length === 0) return describe(error)
  return items.map((item) => {
    const location = item?.location
    if (location === null || location === undefined) return String(item?.text ?? item)
    return `${location.file}:${location.line}:${location.column}  ${item.text}`
  }).join('\n')
}

function sourceKeyOf(source) {
  if (source.kind === 'local') return `local:${source.dir}`
  return `git:${source.repo}#${source.ref}:${source.subdir}`
}

function emptyCache() {
  return { signature: null, payload: null, building: null, text: null, textPayload: null }
}

function forgetBuilds(state) {
  state.build = emptyCache()
}

/** Whether one absolute path is inside a directory, comparing resolved paths. */
function isInside(directory, file) {
  const base = canonicalPath(directory)
  return file.startsWith(base.endsWith(sep) ? base : `${base}${sep}`)
}

/** The resolved form of a path that exists, else the path itself. */
function canonicalPath(path) {
  try {
    return realpathSync(path)
  } catch (error) {
    return path
  }
}

function normalizeRelative(value) {
  return value.replace(/\\/g, '/').replace(/^\.\//, '')
}

function describe(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Answer one POST with JSON, refusing oversized or cross-origin requests. */
function handleAction(request, response, run) {
  const reject = (status, message) => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(JSON.stringify({ ok: false, message }))
  }
  if (request.method !== 'POST') {
    reject(405, 'POST is required.')
    return
  }
  const origin = request.headers.origin
  if (typeof origin === 'string' && origin !== '' && !sameHost(origin, request.headers.host)) {
    reject(403, 'Cross-origin requests are refused.')
    return
  }
  const chunks = []
  let size = 0
  request.on('data', (chunk) => {
    size += chunk.length
    if (size > BODY_LIMIT) {
      reject(413, 'Request body is too large.')
      request.destroy()
      return
    }
    chunks.push(chunk)
  })
  request.on('end', () => {
    let body = null
    if (chunks.length > 0) {
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch (error) {
        reject(400, 'Request body must be JSON.')
        return
      }
    }
    Promise.resolve()
      .then(() => run(body))
      .then((value) => {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify(value ?? { ok: true }))
      })
      .catch((error) => reject(500, describe(error)))
  })
}

function jsonResponse(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return new Response(text, {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function sameHost(origin, host) {
  if (typeof host !== 'string') return false
  try {
    return new URL(origin).host === host
  } catch (error) {
    return false
  }
}
