// Code map: pure rules for turning a project's file list into CODEMAP.md. No engine calls.

export const MAP_FILE = 'CODEMAP.md'
const NOTES_START = '<!-- notes:start -->'
const NOTES_END = '<!-- notes:end -->'

// Files worth mapping: source, styles, SQL and config that code depends on.
const SOURCE = /\.(?:tsx?|jsx?|mjs|cjs|vue|svelte|astro|py|rb|php|go|rs|java|kt|cs|swift|dart|sql|prisma|graphql|gql|css|scss)$/i
const SKIP = /(?:^|\/)(?:__tests__|__mocks__|fixtures|playground|examples?|e2e|node_modules|dist|build|out|coverage|\.next|\.nuxt|\.svelte-kit|\.output|\.turbo|\.vercel|vendor|test-results|playwright-report)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.min\.(?:js|css)$|\.d\.ts$|(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/
const CONFIG = /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|vite\.config\.[jt]s|next\.config\.[cm]?[jt]s|nuxt\.config\.[jt]s|svelte\.config\.js|tailwind\.config\.[cm]?[jt]s|playwright\.config\.[jt]s|vitest\.config\.[jt]s|jest\.config\.[cm]?[jt]s|manifest\.(?:json|webmanifest)|supabase\/config\.toml|docker-compose\.ya?ml|Dockerfile)$/

export function isMapped(path: string): boolean {
  return !SKIP.test(path) && (SOURCE.test(path) || CONFIG.test(path))
}

// Reads exported names cheaply with patterns; no parsing. Enough to tell what a file offers.
export function exportsOf(path: string, text: string): string[] {
  const names = new Set<string>()
  const add = (n?: string) => {
    if (n && /^[A-Za-z_$][\w$]*$/.test(n) && n.length <= 40) names.add(n)
  }
  if (/\.(?:tsx?|jsx?|mjs|cjs|vue|svelte|astro)$/i.test(path)) {
    for (const m of text.matchAll(/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum|abstract\s+class)\s+([A-Za-z_$][\w$]*)/gm)) add(m[1])
    for (const m of text.matchAll(/^export\s*\{([^}]+)\}/gm)) for (const part of (m[1] ?? '').split(',')) add(part.trim().split(/\s+as\s+/).pop())
    if (names.size === 0 && /^export\s+default\b/m.test(text)) names.add('default')
  } else if (/\.py$/i.test(path)) {
    for (const m of text.matchAll(/^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/gm)) if (!m[1]?.startsWith('_')) add(m[1])
  } else if (/\.sql$/i.test(path)) {
    for (const m of text.matchAll(/\bcreate\s+(?:or\s+replace\s+)?(?:table|view|function|policy|trigger|type|index)\s+(?:if\s+not\s+exists\s+)?(?:"?[\w]+"?\.)?"?([\w]+)"?/gi)) add(m[1])
  } else if (/\.prisma$/i.test(path)) {
    for (const m of text.matchAll(/^(?:model|enum)\s+(\w+)/gm)) add(m[1])
  }
  return [...names].slice(0, 12)
}

export type Entry = { path: string; exports: string[] }

const MAX_LINES = 450
const BIG_FOLDER = 80 // above this many files, a folder lists names only

// Builds the map: notes first (kept as they were), then folders with their files and exports.
export function renderMap(project: string, entries: Entry[], notes: string): string {
  const byDir = new Map<string, Entry[]>()
  for (const e of [...entries].sort((a, b) => a.path.localeCompare(b.path))) {
    const i = e.path.lastIndexOf('/')
    const dir = i < 0 ? '.' : e.path.slice(0, i)
    const list = byDir.get(dir) ?? []
    list.push(e)
    byDir.set(dir, list)
  }
  const out: string[] = [
    `# Code map: ${project}`,
    '',
    '<!-- Generated and kept up to date automatically by the ph1-pwa-kit plugin. Edit only the Notes section; the rest is rewritten. -->',
    '',
    'Read this first to find where things live, then open only the files you need. Test files are not listed: find them with Glob.',
    '',
    '## Notes (where to find things)',
    '',
    NOTES_START,
    notes.trim() || '_Add one line per hard-to-find thing, e.g. "Gantt chart drawing: src/features/schedule/GanttChart.tsx"._',
    NOTES_END,
    '',
    `## Files (${entries.length})`,
    '',
  ]
  let lines = out.length
  let cut = 0
  for (const [dir, list] of byDir) {
    if (lines >= MAX_LINES) {
      cut += list.length
      continue
    }
    out.push(`### ${dir === '.' ? '(project root)' : `${dir}/`}`)
    lines++
    if (list.length > BIG_FOLDER) {
      out.push(list.map(e => e.path.slice(e.path.lastIndexOf('/') + 1)).join(', '))
      lines++
    } else {
      for (const e of list) {
        const name = e.path.slice(e.path.lastIndexOf('/') + 1)
        out.push(`- ${name}${e.exports.length ? ` - ${e.exports.join(', ')}` : ''}`)
        lines++
      }
    }
    out.push('')
    lines++
  }
  if (cut > 0) out.push(`_${cut} more files in further folders: search with Grep or Glob._`, '')
  return out.join('\n')
}

// ---------- an index plus one map per area, for projects too big for one map ----------

export const AREA_DIR = '.codemap'
// Sizes in characters (about 4 per token): small enough to read cheaply.
const SINGLE_MAX = 16_000 // a project whose listing fits keeps one CODEMAP.md (about 4,000 tokens)
const AREA_MAX = 12_000 // an area bigger than this is split one folder level further (about 3,000 tokens)
const INLINE_MAX = 6 // an area with this many files or fewer is listed in the index itself

const sizeOf = (entries: Entry[]) => folderLines(entries).join('\n').length
const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

// The folder listing for some files: headings per folder, one line per file (names only in big folders).
export function folderLines(entries: Entry[]): string[] {
  const byDir = new Map<string, Entry[]>()
  for (const e of [...entries].sort((a, b) => a.path.localeCompare(b.path))) {
    const d = dirOf(e.path) || '.'
    const list = byDir.get(d) ?? []
    list.push(e)
    byDir.set(d, list)
  }
  const out: string[] = []
  for (const [dir, list] of byDir) {
    out.push(`### ${dir === '.' ? '(project root)' : `${dir}/`}`)
    if (list.length > BIG_FOLDER) out.push(list.map(e => e.path.slice(e.path.lastIndexOf('/') + 1)).join(', '))
    else for (const e of list) out.push(`- ${e.path.slice(e.path.lastIndexOf('/') + 1)}${e.exports.length ? ` - ${e.exports.join(', ')}` : ''}`)
    out.push('')
  }
  return out
}

export type Area = { dir: string; entries: Entry[] }

// Splits the files into areas: by top folder, then one level deeper wherever an area is still too big.
// Files directly in the project root stay in the index.
export function planAreas(entries: Entry[]): { rootFiles: Entry[]; areas: Area[] } {
  const rootFiles = entries.filter(e => !e.path.includes('/'))
  const areas: Area[] = []
  const split = (prefix: string, files: Entry[], depth: number) => {
    const groups = new Map<string, Entry[]>()
    const direct: Entry[] = []
    for (const e of files) {
      const rest = e.path.slice(prefix.length)
      const seg = rest.includes('/') ? rest.slice(0, rest.indexOf('/')) : ''
      if (!seg) direct.push(e)
      else groups.set(seg, [...(groups.get(seg) ?? []), e])
    }
    if (direct.length && prefix) areas.push({ dir: prefix.replace(/\/$/, ''), entries: direct })
    for (const [seg, list] of groups) {
      const dir = `${prefix}${seg}`
      if (sizeOf(list) <= AREA_MAX || depth >= 5) areas.push({ dir, entries: list })
      else split(`${dir}/`, list, depth + 1)
    }
  }
  split('', entries.filter(e => e.path.includes('/')), 0)
  return { rootFiles, areas: areas.sort((a, b) => a.dir.localeCompare(b.dir)) }
}

export const areaFile = (dir: string) => `${AREA_DIR}/${dir.replace(/[\\/]+/g, '-')}.md`

// One line saying what an area holds: its subfolders and a few of the names it exports.
export function areaSummary(area: Area): string {
  const subs = [...new Set(area.entries.map(e => e.path.slice(area.dir.length + 1)).filter(r => r.includes('/')).map(r => r.slice(0, r.indexOf('/'))))]
  const names = [...new Set(area.entries.flatMap(e => e.exports.filter(n => n !== 'default')))].slice(0, 4)
  const parts = [subs.length ? `folders: ${subs.slice(0, 6).join(', ')}${subs.length > 6 ? ', ...' : ''}` : '', names.length ? `e.g. ${names.join(', ')}` : '']
  return parts.filter(Boolean).join('; ')
}

const HEADER = '<!-- Generated and kept up to date automatically by the ph1-pwa-kit plugin. Edit only the Notes section; the rest is rewritten. -->'
const notesBlock = (notes: string, example: string) => [
  '## Notes (where to find things)',
  '',
  NOTES_START,
  notes.trim() || `_Add one line per hard-to-find thing, e.g. "${example}"._`,
  NOTES_END,
  '',
]

// All map files for a project: just CODEMAP.md when it fits, else an index plus .codemap/<area>.md files.
// `notes` maps each file's path (CODEMAP.md or .codemap/x.md) to the Notes it already had.
export function buildMaps(project: string, entries: Entry[], notes: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>()
  if (sizeOf(entries) <= SINGLE_MAX) {
    out.set(MAP_FILE, renderMap(project, entries, notes.get(MAP_FILE) ?? ''))
    return out
  }
  const { rootFiles, areas } = planAreas(entries)
  const inline = areas.filter(a => a.entries.length <= INLINE_MAX)
  const own = areas.filter(a => a.entries.length > INLINE_MAX)
  const index = [
    `# Code map: ${project}`,
    '',
    HEADER,
    '',
    `This project is big, so the map is split: this index, plus one map per area in \`${AREA_DIR}/\`. Find the area you need below, read its map, then open only the files you need. Test files are not listed: find them with Glob.`,
    '',
    ...notesBlock(notes.get(MAP_FILE) ?? '', 'Gantt chart drawing: src/features/schedule/GanttChart.tsx'),
    `## Areas (${entries.length} files)`,
    '',
    ...own.map(a => {
      const sum = areaSummary(a)
      return `- \`${a.dir}/\` (${a.entries.length} files) -> \`${areaFile(a.dir)}\`${sum ? ` - ${sum}` : ''}`
    }),
    '',
  ]
  const small = [...rootFiles, ...inline.flatMap(a => a.entries)]
  if (small.length) index.push('## Small folders and root files', '', ...folderLines(small))
  out.set(MAP_FILE, index.join('\n'))
  for (const a of own) {
    const file = areaFile(a.dir)
    out.set(
      file,
      [
        `# Code map: ${project} / ${a.dir}/`,
        '',
        HEADER,
        '',
        `Part of the project's code map (index: \`${MAP_FILE}\` at the project root). ${a.entries.length} files.`,
        '',
        ...notesBlock(notes.get(file) ?? '', `the main entry point of ${a.dir}`),
        '## Files',
        '',
        ...folderLines(a.entries),
      ].join('\n'),
    )
  }
  return out
}

// The Notes section of an existing map, so a rewrite keeps it.
export function notesOf(existing: string): string {
  const a = existing.indexOf(NOTES_START)
  const b = existing.indexOf(NOTES_END)
  if (a < 0 || b < a) return ''
  const inner = existing.slice(a + NOTES_START.length, b).trim()
  return /^_Add one line per hard-to-find thing/.test(inner) ? '' : inner
}

// Commands that change the file layout, so the map needs a refresh.
export const changesLayout = (command: string): boolean =>
  /\b(?:git\s+(?:mv|rm|checkout|switch|pull|merge|rebase|reset|stash)|mv|rm|rmdir|mkdir|cp|Move-Item|Remove-Item|New-Item|Copy-Item|Rename-Item|npx\s+create-|npm\s+create|degit)\b/.test(command)
