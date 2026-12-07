import { expect, mock, test } from 'claude-code/testing'

import { withMapAttributes } from '../hooks/codemap'
import { buildMaps, changesLayout, exportsOf, isMapped, notesOf, renderMap } from '../hooks/codemap-logic'

test('only source and config files are mapped', () => {
  expect(isMapped('src/features/schedule/GanttChart.tsx')).toBe(true)
  expect(isMapped('supabase/migrations/001_init.sql')).toBe(true)
  expect(isMapped('package.json')).toBe(true)
  expect(isMapped('node_modules/react/index.js')).toBe(false)
  expect(isMapped('dist/assets/app.js')).toBe(false)
  expect(isMapped('src/types/env.d.ts')).toBe(false)
  expect(isMapped('src/lib/date.test.ts')).toBe(false)
  expect(isMapped('src/__tests__/a.ts')).toBe(false)
  expect(isMapped('public/logo.png')).toBe(false)
  expect(isMapped('README.md')).toBe(false)
})

test('exports are read with simple patterns', () => {
  const ts = 'import x from "y"\nexport function GanttChart() {}\nexport const useGantt = () => 1\nexport type Bar = {}\nconst hidden = 1\nexport { hidden as visible, other }\n'
  expect(exportsOf('a.tsx', ts)).toEqual(['GanttChart', 'useGantt', 'Bar', 'visible', 'other'])
  expect(exportsOf('a.tsx', 'export default () => null')).toEqual(['default'])
  expect(exportsOf('m.sql', 'create table if not exists public.projects (id int);\ncreate policy "read_own" on projects')).toEqual(['projects', 'read_own'])
  expect(exportsOf('a.py', 'def run():\n  pass\ndef _private():\n  pass\nclass Job:\n  pass')).toEqual(['run', 'Job'])
})

test('the map groups files by folder, keeps its notes, and lists big folders compactly', () => {
  const entries = [
    { path: 'src/features/schedule/GanttChart.tsx', exports: ['GanttChart'] },
    { path: 'src/lib/date.ts', exports: ['formatDate', 'weekOf'] },
    ...Array.from({ length: 35 }, (_, i) => ({ path: `src/icons/Icon${i}.tsx`, exports: [`Icon${i}`] })),
  ]
  const map = renderMap('site-planner', entries, 'Gantt chart drawing: src/features/schedule/GanttChart.tsx')
  expect(map).toContain('# Code map: site-planner')
  expect(map).toContain('### src/features/schedule/\n- GanttChart.tsx - GanttChart')
  expect(map).toContain('- date.ts - formatDate, weekOf')
  expect(map).toContain('- Icon0.tsx - Icon0') // folders up to 80 files list each file
  expect(notesOf(map)).toBe('Gantt chart drawing: src/features/schedule/GanttChart.tsx')
  expect(notesOf(renderMap('x', entries, ''))).toBe('') // the placeholder isn't a note
})

test('layout-changing commands are recognised', () => {
  expect(changesLayout('git mv src/a.ts src/b.ts')).toBe(true)
  expect(changesLayout('mkdir -p src/features/x')).toBe(true)
  expect(changesLayout('git pull')).toBe(true)
  expect(changesLayout('npm test')).toBe(false)
  expect(changesLayout('git status')).toBe(false)
})

test('the map is written at the project root without any command, and its notes survive a refresh', async ($, on) => {
  const files = new Map<string, string>([
    ['/work/app/src/features/schedule/GanttChart.tsx', 'export function GanttChart() {}'],
    ['/work/app/src/lib/date.ts', 'export const formatDate = () => ""'],
    ['/work/app/package.json', '{}'],
    ['/work/app/CODEMAP.md', '# old\n<!-- notes:start -->\nAuth checks: src/server/auth\n<!-- notes:end -->\n'],
  ])
  const clock = mock.clock(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('tool.register', (_: unknown, e: { name: string }) => ({ value: { tool: e.name } }))
  on('env.get', (_: unknown, e: { name: string }) => ({ value: e.name === 'HOME' ? '/home/tester' : undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => {
    const a = e.argv.slice(1).join(' ')
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (a.startsWith('rev-parse --show-toplevel')) return ok('/work/app\n')
    if (a.startsWith('ls-files')) return ok('src/features/schedule/GanttChart.tsx\nsrc/lib/date.ts\npackage.json\nREADME.md\n')
    return ok('')
  })
  on('fs.list', (_: unknown, e: { path: string }) => ({
    value: [...files.keys()]
      .filter(k => k.startsWith(e.path + '/') && !k.slice(e.path.length + 1).includes('/'))
      .map(k => ({ name: k.slice(e.path.length + 1), kind: 'file', size: files.get(k)!.length, mtimeMs: 1, isLink: false })),
  }))
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: files.has(e.path) }))
  on('fs.read', (_: unknown, e: { path: string }) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })

  await $.session.start({ cwd: '/work/app', surface: 'vscode', isInteractive: true })
  await clock.advance(3500)

  const map = files.get('/work/app/CODEMAP.md') ?? ''
  expect(map).toContain('### src/features/schedule/\n- GanttChart.tsx - GanttChart')
  expect(map).toContain('- date.ts - formatDate')
  expect(map).not.toContain('README.md')
  expect(map).toContain('Auth checks: src/server/auth') // the notes were kept
  expect(files.get('/home/tester/.claude/CLAUDE.md') ?? '').toContain('## Ph1 code map')
  expect(files.get('/home/tester/.claude/CLAUDE.md') ?? '').toContain('commit them along with your changes')
  expect(files.get('/work/app/.gitattributes') ?? '').toContain('CODEMAP.md merge=union')
})

test('a big project gets an index plus one map per area, small folders stay in the index, notes stay per file', () => {
  const name = (i: number) => `ScheduleTimelineComponent${i}`
  const entries = [
    { path: 'package.json', exports: [] },
    ...Array.from({ length: 200 }, (_, i) => ({ path: `src/features/schedule/part${i % 5}/${name(i)}.tsx`, exports: [name(i), `use${name(i)}`] })),
    ...Array.from({ length: 70 }, (_, i) => ({ path: `src/server/api/projectRoutesHandler${i}.ts`, exports: [`getProjectRoutes${i}`, `postProjectRoutes${i}`] })),
    { path: 'scripts/seed.ts', exports: ['seed'] },
  ]
  const notes = new Map([
    ['CODEMAP.md', 'Auth checks: src/server/auth'],
    ['.codemap/src-server.md', 'Pagination helper: src/server/api/projectRoutesHandler1.ts'],
  ])
  const maps = buildMaps('site-planner', entries, notes)
  const index = maps.get('CODEMAP.md') ?? ''
  // The schedule feature is too big for one area map: it is split by its subfolders.
  expect(index).toContain('`src/features/schedule/part0/` (40 files) -> `.codemap/src-features-schedule-part0.md`')
  expect(index).toContain('`src/server/` (70 files) -> `.codemap/src-server.md`')
  expect(index).toContain('- seed.ts - seed') // a small folder, listed in the index itself
  expect(index).toContain('Auth checks: src/server/auth')
  expect(maps.get('.codemap/src-server.md') ?? '').toContain('Pagination helper: src/server/api/projectRoutesHandler1.ts')
  expect(maps.get('.codemap/src-features-schedule-part0.md') ?? '').toContain(`- ${name(0)}.tsx - ${name(0)}, use${name(0)}`)
  // Every map stays small enough to read cheaply, and every file is listed somewhere.
  for (const text of maps.values()) expect(text.length).toBeLessThan(14_000)
  const all = [...maps.values()].join('\n')
  for (const e of entries) expect(all).toContain(e.path.slice(e.path.lastIndexOf('/') + 1))
})

test('a small project keeps a single map', () => {
  const maps = buildMaps('app', [{ path: 'src/a.ts', exports: ['a'] }, { path: 'src/b.ts', exports: ['b'] }], new Map())
  expect([...maps.keys()]).toEqual(['CODEMAP.md'])
})

test('.gitattributes gets the two merge lines once, keeping what was there', () => {
  const fresh = withMapAttributes('') ?? ''
  expect(fresh).toContain('CODEMAP.md merge=union')
  expect(fresh).toContain('.codemap/*.md merge=union')
  expect(withMapAttributes(fresh)).toBeUndefined() // already there: nothing to change
  const mine = withMapAttributes('*.png binary') ?? ''
  expect(mine.startsWith('*.png binary\n')).toBe(true)
  expect(mine).toContain('CODEMAP.md merge=union')
})
