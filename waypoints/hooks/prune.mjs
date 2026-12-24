// The data folder's upkeep: which chats' files the pane lists, how many are old, what /waypoints prune deletes and the delete it runs, and how the folder is named
// to the person. Pure, so the rules are tested without the engine.

export const OTHERS_MS = 3600000 // other chats' goals shown in /waypoints
export const WARN_AT = 50 // old files: the count turns yellow and the pane names the folder
export const ALERT_AT = 100 // old files: the count turns red

export const DEAD_MS = 24 * 3600000 // restore() never loads a file this old again
export const PRUNE_MAX = 200 // files one /waypoints prune deletes at most

// Whether /waypoints prune would delete this file. item: { name, mtimeMs, goal }, goal null
// for a file that did not parse. Never this chat's file; never a running goal touched within
// DEAD_MS. A file that did not parse is kept for OTHERS_MS, as another chat may be writing it
// right now.
export function isOld(it, { now, self }) {
  const old = (ms) => now - (ms || 0) > OTHERS_MS
  if (it.name === self) return false
  if (now - (it.mtimeMs || 0) > DEAD_MS) return true
  if (!it.goal) return old(it.mtimeMs)
  return it.goal.status !== 'running' && old(it.goal.endedAt || it.mtimeMs)
}

// How many there are, which the pane shows: every one, past what a single run takes
export function countOld(items, ctx) {
  return items.filter((it) => isOld(it, ctx)).length
}

// The file names one /waypoints prune deletes, oldest first
export function pickPrunable(items, ctx) {
  return items
    .filter((it) => isOld(it, ctx))
    .sort((a, b) => (a.mtimeMs || 0) - (b.mtimeMs || 0))
    .slice(0, PRUNE_MAX)
    .map((it) => it.name)
}

// What cmd would read as syntax rather than as a path
const CMD_META = /[&|<>^%!"]/

// cmd refuses a line past 8191 characters and then deletes nothing
const CMD_LINE_MAX = 8000

// The host's delete as argvs to run in turn, no shell: each path is its own argument. On
// Windows `del` lives in cmd, which parses the line again, so a path holding a cmd
// metacharacter deletes nothing (null) and the person is sent to the folder instead, and
// the paths are split so that no line passes CMD_LINE_MAX.
export function deleteArgvs(win, paths) {
  if (!win) return [['rm', '-f', '--', ...paths]]
  if (paths.some((p) => CMD_META.test(p))) return null
  const head = ['cmd', '/d', '/c', 'del', '/f', '/q']
  const argvs = []
  let length = CMD_LINE_MAX
  for (const path of paths) {
    const arg = path.replace(/\//g, '\\')
    const cost = arg.length + 3 // the space before it, and quotes round a path with a space
    if (length + cost > CMD_LINE_MAX) {
      argvs.push([...head])
      length = head.join(' ').length
    }
    argvs[argvs.length - 1].push(arg)
    length += cost
  }
  return argvs
}

// The folder as the person's system writes it, ending in a separator: a Windows home
// (with a `\`) turns every `/` into `\`
export function shownPath(path) {
  const p = String(path || '')
  return p.includes('\\') ? p.replace(/\//g, '\\') + '\\' : p + '/'
}
