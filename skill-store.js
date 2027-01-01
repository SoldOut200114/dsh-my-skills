/**
 * Skills authored inside the panel's content directory, and their installation
 * into the Host's skill registry.
 *
 * The project declares its skills as standard agent-skill folders: each
 * `content/skill/<id>/SKILL.md` holds YAML frontmatter plus a Markdown body.
 * This module reads those files and turns each into a runtime skill
 * registration, so an installed skill is callable by the model on its next step
 * and disappears when it is turned off.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const SKILL_DIR = 'skill'
const STATE_FILE = 'skills.json'
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** The per-skill file name inside each skill folder. */
const SKILL_FILE = 'SKILL.md'
/** Heading that introduces the copy-paste examples inside a SKILL.md body. */
const EXAMPLES_HEADING = /\n##[ \t]*(?:使用示例|Examples?|Usage)[ \t]*\r?\n/

/** The directory that holds a project's skill modules. */
export function skillsDirOf(contentDir) {
  return join(contentDir, SKILL_DIR)
}

/** The declared skill state file for one plugin sandbox. */
export function skillsStateFile(paths) {
  return join(paths.root, STATE_FILE)
}

/** The skill ids the panel has installed, in the order they were turned on. */
export async function readInstalledSkills(paths) {
  try {
    const parsed = JSON.parse(await readFile(skillsStateFile(paths), 'utf8'))
    const installed = parsed?.installed
    if (!Array.isArray(installed)) return []
    return installed.filter((id) => typeof id === 'string' && SKILL_NAME.test(id))
  } catch (error) {
    return []
  }
}

/** Persist the installed skill ids. */
export async function writeInstalledSkills(paths, ids) {
  await mkdir(paths.root, { recursive: true })
  await writeFile(skillsStateFile(paths), `${JSON.stringify({ installed: ids }, null, 2)}\n`, 'utf8')
}

/**
 * Read the project's skill declarations from its standard SKILL.md folders.
 * @param dir - the project's `skill` directory.
 * @returns the usable definitions, plus one row per declaration that cannot be installed.
 */
export async function readSkillDeclarations(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    return { skills: [], errors: [], missing: true }
  }
  const folders = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .map((entry) => entry.name)
    .sort((left, right) => (left < right ? -1 : 1))
  const skills = []
  const errors = []
  let found = false
  for (const name of folders) {
    let text
    try {
      text = await readFile(join(dir, name, SKILL_FILE), 'utf8')
    } catch (error) {
      continue // a folder without SKILL.md is not a skill declaration
    }
    found = true
    const normalized = normalizeSkill(parseSkillMarkdown(text, name))
    if (normalized.error === null) skills.push(normalized.skill)
    else errors.push({ id: normalized.skill.id, name: normalized.skill.name, error: normalized.error })
  }
  if (!found) return { skills: [], errors: [], missing: true }
  return { skills, errors, missing: false }
}

/**
 * Parse one SKILL.md file: YAML frontmatter for metadata, the Markdown body for
 * instructions, and an optional examples section split into copy-paste templates.
 * @param text - the raw SKILL.md content.
 * @param folderName - the skill folder name, used as the id fallback.
 */
function parseSkillMarkdown(text, folderName) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  const meta = {}
  let body = text
  if (front !== null) {
    for (const line of front[1].split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed === '' || trimmed.startsWith('#')) continue
      const colon = trimmed.indexOf(':')
      if (colon === -1) continue
      meta[trimmed.slice(0, colon).trim()] = trimmed.slice(colon + 1).trim()
    }
    body = text.slice(front[0].length)
  }
  const heading = EXAMPLES_HEADING.exec(body)
  let instructions = body
  let examplesText = ''
  if (heading !== null) {
    instructions = body.slice(0, heading.index)
    examplesText = body.slice(heading.index + heading[0].length)
  }
  return {
    id: meta.name || folderName,
    name: meta.title || meta.name || folderName,
    summary: meta.description || '',
    instructions: instructions.trim(),
    category: meta.category || '',
    version: meta.version || '',
    icon: meta.icon || '',
    tags: (meta.tags || '').split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
    examples: splitExamples(examplesText),
  }
}

/** Split the examples section into individual templates, one per `---` rule. */
function splitExamples(text) {
  const blocks = []
  let current = []
  for (const line of text.split(/\r?\n/)) {
    if (/^---\s*$/.test(line.trim())) {
      blocks.push(current.join('\n'))
      current = []
    } else {
      current.push(line)
    }
  }
  blocks.push(current.join('\n'))
  return blocks.map((block) => block.trim()).filter(Boolean)
}

/** One declared skill as this plugin needs it, or the reason it cannot be installed. */
function normalizeSkill(raw) {
  const input = raw !== null && raw !== undefined && typeof raw === 'object' ? raw : {}
  const text = (value) => (typeof value === 'string' ? value.trim() : '')
  const id = text(input.id) === '' ? slugify(text(input.name)) : text(input.id)
  const name = text(input.name) === '' ? id : text(input.name)
  const instructions = text(input.instructions)
  const skill = {
    id,
    name,
    description: text(input.summary),
    instructions,
    category: text(input.category),
    version: text(input.version),
    icon: text(input.icon),
    tags: Array.isArray(input.tags) ? input.tags.filter((tag) => typeof tag === 'string') : [],
    examples: Array.isArray(input.examples) ? input.examples.map((example) => text(example)).filter(Boolean) : [],
  }
  if (!SKILL_NAME.test(id)) return { skill, error: `Skill id "${id}" must be kebab-case (a-z, 0-9, single dashes).` }
  if (skill.description === '') return { skill, error: 'A skill needs a one-line "summary".' }
  if (instructions === '') return { skill, error: 'A skill needs "instructions".' }
  return { skill, error: null }
}

/** The registration handed to the Host's skill registry for one declared skill. */
export function registrationOf(skill, directory) {
  return {
    name: skill.id,
    description: skill.description,
    whenToUse: skill.description,
    content: contentOf(skill),
    // The registry validates `source` when the model loads the skill, so name it.
    source: 'runtime',
    invocation: { modelInvocable: true, userInvocable: true },
    resourceBase: { kind: 'directory', path: directory },
    metadata: {
      source: 'skill-platform',
      title: skill.name,
      category: skill.category,
      version: skill.version,
      icon: skill.icon,
      tags: skill.tags,
    },
  }
}

/** The instructions the model receives, with the display name kept as a heading. */
function contentOf(skill) {
  const header = skill.name === skill.id ? `# ${skill.name}` : `# ${skill.name} (\`${skill.id}\`)`
  return [header, '', skill.instructions].join('\n')
}

function slugify(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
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

function describe(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/** A cheap fingerprint of a directory tree, so unchanged skills are not re-bundled. */
async function fingerprint(dir) {
  const hash = createHash('sha1')
  const walk = async (current) => {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch (error) {
      hash.update('missing')
      return
    }
    entries.sort((left, right) => (left.name < right.name ? -1 : 1))
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      const info = await stat(full)
      hash.update(`${full}\u0000${info.size}\u0000${info.mtimeMs}\u0001`)
    }
  }
  await walk(dir)
  return hash.digest('hex')
}

/**
 * One plugin instance's skill bookkeeping: what the project declares, which of
 * them are installed, and their live registrations.
 * @param options - sandbox paths, a content-directory resolver, and the install state.
 * @returns list/toggle/restore operations for the routes and the activation path.
 */
export function createSkillManager({ paths, resolveContentDir }) {
  let service = null
  const registrations = new Map()
  let installed = []
  let cache = { signature: null, result: null }

  const declared = async () => {
    const dir = await resolveContentDir()
    if (dir === null) return { skills: [], errors: [], missing: true, directory: null }
    const directory = skillsDirOf(dir)
    const signature = await fingerprint(directory)
    if (cache.signature !== signature || cache.result === null) {
      const result = await readSkillDeclarations(directory)
      cache = { signature, result }
    }
    return { ...cache.result, directory }
  }

  const rows = async () => {
    const found = await declared()
    const rows = found.skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      category: skill.category,
      version: skill.version,
      icon: skill.icon,
      tags: skill.tags,
      instructions: skill.instructions,
      examples: skill.examples,
      installed: registrations.has(skill.id),
      error: null,
    }))
    for (const failure of found.errors) {
      rows.push({
        id: failure.id,
        name: failure.name,
        description: '',
        category: '',
        version: '',
        icon: '',
        tags: [],
        instructions: '',
        examples: [],
        installed: false,
        error: failure.error,
      })
    }
    return { rows, missing: found.missing, directory: found.directory, service: service !== null }
  }

  const register = async (skill, directory) => {
    if (service === null) return { ok: false, message: 'This composition has no skill registry.' }
    if (registrations.has(skill.id)) return { ok: true, message: null }
    try {
      const disposer = service.register(registrationOf(skill, directory))
      registrations.set(skill.id, typeof disposer === 'function' ? disposer : () => {})
      return { ok: true, message: null }
    } catch (error) {
      return { ok: false, message: describe(error) }
    }
  }

  const unregister = (id) => {
    const disposer = registrations.get(id)
    if (disposer === undefined) return
    registrations.delete(id)
    try {
      disposer()
    } catch (error) {
      // A registration whose fiber is already gone needs no further cleanup.
    }
  }

  return {
    /** Attach the Host skill registry, then install whatever the panel had on. */
    async attach(next) {
      service = next
      await this.restore()
    },
    /** Drop every registration this manager owns. */
    detach() {
      for (const id of [...registrations.keys()]) unregister(id)
      service = null
    },
    /** Whether a registry is available in this composition. */
    get attached() {
      return service !== null
    },
    rows,
    /** Install or remove one skill, remembering the choice across restarts. */
    async setEnabled(id, enabled) {
      const found = await declared()
      const skill = found.skills.find((candidate) => candidate.id === id)
      if (skill === undefined) return { ok: false, message: `No skill named "${id}" in the content directory.` }
      if (enabled) {
        const result = await register(skill, found.directory)
        if (!result.ok) return result
      } else {
        unregister(id)
      }
      installed = enabled
        ? [...installed.filter((entry) => entry !== id), id]
        : installed.filter((entry) => entry !== id)
      await writeInstalledSkills(paths, installed)
      return { ok: true, message: null }
    },
    /** Re-install the skills the panel left on, skipping ones no longer declared. */
    async restore() {
      for (const id of [...registrations.keys()]) unregister(id)
      installed = await readInstalledSkills(paths)
      if (installed.length === 0 || service === null) return
      const found = await declared()
      const kept = []
      for (const id of installed) {
        const skill = found.skills.find((candidate) => candidate.id === id)
        if (skill === undefined) continue
        const result = await register(skill, found.directory)
        if (result.ok) kept.push(id)
      }
      if (kept.length !== installed.length) {
        installed = kept
        await writeInstalledSkills(paths, installed)
      }
    },
    /** Drop the discovery cache, e.g. after the source changed. */
    invalidate() {
      cache = { signature: null, result: null }
    },
  }
}

/** Whether a directory exists, used to keep the resolver cheap. */
export function directoryExists(path) {
  try {
    return existsSync(path)
  } catch (error) {
    return false
  }
}

/** The parent directory of a file path, for callers that need it. */
export function parentOf(path) {
  return dirname(path)
}
