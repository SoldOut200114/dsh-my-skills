/**
 * Skill installation against a stand-in for the Host skill registry: turning a
 * declared skill on registers it, turning it off removes it, and the choice
 * survives a plugin reload.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createSkillManager,
  readInstalledSkills,
  readSkillDeclarations,
  registrationOf,
  skillsDirOf,
} from '../skill-store.js'

/** The smallest stand-in for `ctx.skills`: name-keyed registrations with disposers. */
function fakeRegistry() {
  const live = new Map()
  return {
    live,
    register(skill) {
      live.set(skill.name, skill)
      return () => { live.delete(skill.name) }
    },
  }
}

const HELLO_WORLD_SKILL = `---
name: hello-world
description: Say hello in one line.
title: Hello World
icon: 👋
category: starter
version: 1.0.0
tags: demo
---

Greet the user in one short line.
End with 👋.
`

const CODE_REVIEW_SKILL = `---
name: code-review
description: Review code for correctness, readability, and risk.
title: Code review
icon: 🔍
category: dev
version: 1.0.0
tags: code
---

Review the given code and list only real problems.
`

async function project(sandbox) {
  const content = join(sandbox, 'content')
  const dir = skillsDirOf(content)
  await mkdir(join(dir, 'hello-world'), { recursive: true })
  await mkdir(join(dir, 'code-review'), { recursive: true })
  await writeFile(join(dir, 'hello-world', 'SKILL.md'), HELLO_WORLD_SKILL)
  await writeFile(join(dir, 'code-review', 'SKILL.md'), CODE_REVIEW_SKILL)
  return content
}

test('reads a project skill declaration', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-skills-'))
  try {
    const content = await project(sandbox)
    const found = await readSkillDeclarations(skillsDirOf(content))
    assert.equal(found.missing, false)
    assert.deepEqual(found.errors, [])
    assert.deepEqual(found.skills.map((skill) => skill.id), ['code-review', 'hello-world'])
    const hello = found.skills.find((skill) => skill.id === 'hello-world')
    assert.equal(hello.description, 'Say hello in one line.')
    assert.match(hello.instructions, /End with/)
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('reads usage examples from the SKILL.md body', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-skills-'))
  try {
    const content = join(sandbox, 'content')
    const dir = skillsDirOf(content)
    await mkdir(join(dir, 'code-review'), { recursive: true })
    await writeFile(join(dir, 'code-review', 'SKILL.md'), `---
name: code-review
description: Review code.
---

Review the code.

## 使用示例

Look at this:

【paste code here】

---

Also check risk:

【paste code here】
`)
    const found = await readSkillDeclarations(dir)
    assert.equal(found.errors.length, 0)
    assert.deepEqual(found.skills[0].examples, [
      'Look at this:\n\n【paste code here】',
      'Also check risk:\n\n【paste code here】',
    ])
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('reports declarations it cannot install', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-skills-'))
  try {
    const content = join(sandbox, 'content')
    const dir = skillsDirOf(content)
    await mkdir(join(dir, 'bad-name'), { recursive: true })
    await mkdir(join(dir, 'no-summary'), { recursive: true })
    await writeFile(join(dir, 'bad-name', 'SKILL.md'), '---\nname: Not Kebab\ndescription: x\n---\n\ny\n')
    await writeFile(join(dir, 'no-summary', 'SKILL.md'), '---\nname: no-summary\n---\n\ny\n')
    const found = await readSkillDeclarations(dir)
    assert.equal(found.skills.length, 0)
    assert.equal(found.errors.length, 2)
    assert.match(found.errors[0].error, /kebab-case/)
    assert.match(found.errors[1].error, /summary/)
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('reports a missing skill directory without throwing', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-skills-'))
  try {
    const found = await readSkillDeclarations(skillsDirOf(join(sandbox, 'none')))
    assert.equal(found.missing, true)
    assert.deepEqual(found.skills, [])
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('registers a skill with the registry shape DSH expects', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-skills-'))
  try {
    const content = await project(sandbox)
    const found = await readSkillDeclarations(skillsDirOf(content))
    const hello = found.skills.find((skill) => skill.id === 'hello-world')
    const registration = registrationOf(hello, skillsDirOf(content))
    assert.equal(registration.name, 'hello-world')
    assert.match(registration.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    assert.equal(typeof registration.description, 'string')
    assert.equal(typeof registration.content, 'string')
    assert.match(registration.content, /Greet the user/)
    // The registry validates these when the model loads the skill: `source` in
    // particular must be a string, or `skills.get()` throws SKILL_INVALID_DEFINITION.
    assert.equal(registration.source, 'runtime')
    assert.equal(typeof registration.description, 'string')
    assert.equal(typeof registration.content, 'string')
    assert.deepEqual(registration.invocation, { modelInvocable: true, userInvocable: true })
    assert.equal(registration.resourceBase.kind, 'directory')
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('turning a skill on registers it and turning it off removes it', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-skills-'))
  try {
    const content = await project(sandbox)
    const paths = { root: join(sandbox, '.skill-platform') }
    const registry = fakeRegistry()
    const manager = createSkillManager({ paths, resolveContentDir: async () => content })
    await manager.attach(registry)

    let rows = await manager.rows()
    assert.deepEqual(rows.rows.filter((row) => row.installed).map((row) => row.id), [])

    const turnedOn = await manager.setEnabled('hello-world', true)
    assert.equal(turnedOn.ok, true, turnedOn.message)
    assert.equal(registry.live.has('hello-world'), true)
    assert.deepEqual(await readInstalledSkills(paths), ['hello-world'])

    rows = await manager.rows()
    assert.deepEqual(rows.rows.filter((row) => row.installed).map((row) => row.id), ['hello-world'])
    // The row carries the instructions and examples the panel renders.
    const row = rows.rows.find((candidate) => candidate.id === 'hello-world')
    assert.match(row.instructions, /End with/)
    assert.deepEqual(row.examples, [])

    const turnedOff = await manager.setEnabled('hello-world', false)
    assert.equal(turnedOff.ok, true)
    assert.equal(registry.live.has('hello-world'), false)
    assert.deepEqual(await readInstalledSkills(paths), [])
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('re-installs the skills that were on when the plugin reloads', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-skills-'))
  try {
    const content = await project(sandbox)
    const paths = { root: join(sandbox, '.skill-platform') }
    const first = createSkillManager({ paths, resolveContentDir: async () => content })
    await first.attach(fakeRegistry())
    await first.setEnabled('code-review', true)
    first.detach()

    const second = createSkillManager({ paths, resolveContentDir: async () => content })
    const registry = fakeRegistry()
    await second.attach(registry)
    assert.equal(registry.live.has('code-review'), true)
    const rows = await second.rows()
    assert.deepEqual(rows.rows.filter((row) => row.installed).map((row) => row.id), ['code-review'])
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('drops an installed skill that the project no longer declares', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-skills-'))
  try {
    const content = await project(sandbox)
    const paths = { root: join(sandbox, '.skill-platform') }
    const first = createSkillManager({ paths, resolveContentDir: async () => content })
    await first.attach(fakeRegistry())
    await first.setEnabled('hello-world', true)
    first.detach()

    await rm(skillsDirOf(content), { recursive: true, force: true })
    const second = createSkillManager({ paths, resolveContentDir: async () => content })
    const registry = fakeRegistry()
    await second.attach(registry)
    assert.equal(registry.live.size, 0)
    assert.deepEqual(await readInstalledSkills(paths), [])
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('refuses to enable an unknown skill and reports a missing registry', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'skill-platform-skills-'))
  try {
    const content = await project(sandbox)
    const paths = { root: join(sandbox, '.skill-platform') }
    const manager = createSkillManager({ paths, resolveContentDir: async () => content })

    const withoutRegistry = await manager.setEnabled('hello-world', true)
    assert.equal(withoutRegistry.ok, false)
    assert.match(withoutRegistry.message, /no skill registry/)

    await manager.attach(fakeRegistry())
    const unknown = await manager.setEnabled('nope', true)
    assert.equal(unknown.ok, false)
    assert.match(unknown.message, /No skill named/)
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})
