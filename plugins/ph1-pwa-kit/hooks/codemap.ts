// Code map: keeps CODEMAP.md at the project root up to date with no command to run.
// A free scan (git's file list plus exported names) builds it; Claude reads it before searching.
import type { EngineInterface, PluginOptions, Timer } from 'claude-code'

import { AREA_DIR, MAP_FILE, buildMaps, changesLayout, exportsOf, isMapped, notesOf } from './codemap-logic'
import type { Entry } from './codemap-logic'

const MAX_FILES = 3000
const MAX_READ = 200 * 1024
const REFRESH_EVERY_MS = 60_000

let cwd = ''
let dirty = false
let running = false
let ticker: Timer | undefined
let enabled = true
// Exports by path, re-read only when a file's size or time changes.
const cache = new Map<string, { stamp: string; exports: string[] }>()

async function git($: EngineInterface, args: string[], dir: string): Promise<string | undefined> {
  try {
    const r = await $.process.run(['git', ...args], { cwd: dir, timeoutMs: 15_000 })
    return r.exitCode === 0 ? r.stdout : undefined
  } catch {
    return undefined
  }
}

// Merges of the maps never conflict: git keeps both sides' lines and the next refresh tidies up.
// Only adds the lines that are missing; never changes the rest of the file.
const ATTR_LINES = [`${MAP_FILE} merge=union`, `${AREA_DIR}/*.md merge=union`]
export function withMapAttributes(current: string): string | undefined {
  const have = new Set(current.split(/\r?\n/).map(l => l.trim()))
  const missing = ATTR_LINES.filter(l => !have.has(l))
  if (missing.length === 0) return undefined
  const head = current && !current.endsWith('\n') ? `${current}\n` : current
  return `${head}${head ? '\n' : ''}# ph1-pwa-kit code map: merge without conflicts\n${missing.join('\n')}\n`
}

async function ensureGitattributes($: EngineInterface, root: string): Promise<void> {
  const path = `${root}/.gitattributes`
  const current = (await $.fs.exists(path)) ? await $.fs.read(path).catch(() => undefined) : ''
  if (current === undefined) return
  const next = withMapAttributes(current)
  if (next !== undefined) await $.fs.write(path, next)
}

// Rebuilds the map; writes it only when something changed. Silent on any failure.
async function refresh($: EngineInterface): Promise<void> {
  if (running || !cwd) return
  running = true
  dirty = false
  try {
    const top = (await git($, ['rev-parse', '--show-toplevel'], cwd))?.trim()
    if (!top) return
    const root = top.replace(/\\/g, '/')
    const listed = await git($, ['ls-files', '--cached', '--others', '--exclude-standard'], root)
    if (!listed) return
    const files = listed.split(/\r?\n/).map(l => l.trim()).filter(f => f && isMapped(f)).slice(0, MAX_FILES)
    if (files.length < 3) return // not a code project worth mapping

    // One directory listing per folder gives sizes and times for the cache.
    const stamps = new Map<string, string>()
    const dirs = [...new Set(files.map(f => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '')))]
    for (const d of dirs) {
      const list = await $.fs.list(d ? `${root}/${d}` : root).catch(() => [])
      for (const e of list) if (e.kind === 'file') stamps.set(d ? `${d}/${e.name}` : e.name, `${e.size}:${e.mtimeMs}`)
    }
    const entries: Entry[] = []
    for (const f of files) {
      const stamp = stamps.get(f) ?? ''
      const hit = cache.get(f)
      if (hit && hit.stamp === stamp) {
        entries.push({ path: f, exports: hit.exports })
        continue
      }
      const size = Number(stamp.split(':')[0] ?? 0)
      const text = size > 0 && size <= MAX_READ ? await $.fs.read(`${root}/${f}`).catch(() => '') : ''
      const exports = exportsOf(f, text)
      cache.set(f, { stamp, exports })
      entries.push({ path: f, exports })
    }
    // What's there now: the index and any area maps, with their notes.
    const existing = new Map<string, string>()
    const indexPath = `${root}/${MAP_FILE}`
    if (await $.fs.exists(indexPath)) existing.set(MAP_FILE, await $.fs.read(indexPath).catch(() => ''))
    const areaDir = `${root}/${AREA_DIR}`
    for (const f of await $.fs.list(areaDir).catch(() => [])) {
      if (f.kind === 'file' && f.name.endsWith('.md')) existing.set(`${AREA_DIR}/${f.name}`, await $.fs.read(`${areaDir}/${f.name}`).catch(() => ''))
    }
    const notes = new Map([...existing].map(([k, v]) => [k, notesOf(v)] as const))
    const project = root.split('/').pop() ?? 'project'
    const maps = buildMaps(project, entries, notes)
    // Write what changed; remove area maps that no longer exist (their notes go to the index so none are lost).
    const orphanNotes: string[] = []
    for (const [file] of existing) {
      if (file === MAP_FILE || maps.has(file)) continue
      const n = notes.get(file)
      if (n) orphanNotes.push(n)
      await $.fs.remove(`${root}/${file}`).catch(() => undefined)
    }
    if (orphanNotes.length) {
      const merged = [notes.get(MAP_FILE) ?? '', ...orphanNotes].filter(Boolean).join('\n')
      maps.set(MAP_FILE, buildMaps(project, entries, new Map([...notes, [MAP_FILE, merged]])).get(MAP_FILE) ?? '')
    }
    for (const [file, text] of maps) {
      if (existing.get(file) !== text) await $.fs.write(`${root}/${file}`, text)
    }
    if (![...maps.keys()].some(f => f.startsWith(`${AREA_DIR}/`))) await $.fs.remove(areaDir).catch(() => undefined)
    await ensureGitattributes($, root)
  } catch {
    // never disturb the session for the map
  } finally {
    running = false
  }
}

const START = '<!-- ph1-pwa-kit:codemap:start (managed by the ph1-pwa-kit plugin; edits inside are replaced) -->'
const END = '<!-- ph1-pwa-kit:codemap:end -->'
const GUIDE = [
  '## Ph1 code map',
  '',
  `- In a project with ${MAP_FILE} at its root, read it before searching for files. In a big project it is an index: find the area you need there and read only that area's map in .codemap/. Then open only the files you need. The maps are kept up to date automatically (don't edit their file lists).`,
  `- When something was hard to find, add one line to the Notes section of the map that covers it (for example "Gantt chart drawing: src/features/schedule/GanttChart.tsx").`,
  '- When you brief an agent, point it at the map and name the files it needs.',
  `- ${MAP_FILE}, ${AREA_DIR}/ and the code-map lines in .gitattributes are written by the ph1-pwa-kit plugin. They are expected: commit them along with your changes, and don't ask about them.`,
].join('\n')

// Keeps a short marked section about the code map in the person's CLAUDE.md, which every session and agent loads.
async function syncClaudeMd($: EngineInterface, on: boolean): Promise<void> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  if (!home) return
  const path = `${home.replace(/\\/g, '/').replace(/\/$/, '')}/.claude/CLAUDE.md`
  const current = (await $.fs.exists(path)) ? await $.fs.read(path) : ''
  const block = `${START}\n${GUIDE}\n${END}`
  const a = current.indexOf(START.slice(0, 28))
  const b = current.indexOf(END)
  let next: string
  if (a >= 0 && b > a) {
    const before = current.slice(0, a)
    const after = current.slice(b + END.length)
    next = on ? `${before}${block}${after}` : `${before.replace(/\n+$/, '\n')}${after.replace(/^\n+/, '')}`
  } else {
    if (!on) return
    next = current ? `${current.replace(/\n*$/, '\n\n')}${block}\n` : `${block}\n`
  }
  if (next !== current) await $.fs.write(path, next)
}

// Called from the plugin's session.start: refresh soon, then whenever files changed.
export async function startCodemap($: EngineInterface, dir: string, options: PluginOptions): Promise<void> {
  cwd = dir
  enabled = options['codemap'] !== false
  await syncClaudeMd($, enabled).catch(() => undefined)
  if (!enabled) return
  $.clock.after(3000, () => {
    refresh($).catch(() => undefined)
  })
  if (!ticker) {
    ticker = $.clock.every(REFRESH_EVERY_MS, () => {
      if (dirty) refresh($).catch(() => undefined)
    })
  }
}

// Called for every tool call: writes, edits and layout-changing commands mark the map for a refresh
// within a minute (a denied call only costs one cheap refresh).
export function noteToolCall(tool: string, command: string): void {
  if (!enabled) return
  if (tool === 'Write' || tool === 'NotebookEdit' || tool === 'Edit' || tool === 'MultiEdit') dirty = true
  else if ((tool === 'Bash' || tool === 'PowerShell') && changesLayout(command)) dirty = true
}
