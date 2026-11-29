// lib/sessions.mjs — 会话目录扫描（只 readdir + stat，不解压）
//
// 目录结构（实测）：
//   <DSH_HOME>/sessions/<project>/<sessionDir>/session.v4.jsonl.zstd
//
// 三个容易踩的点：
//
// ① **会话目录有两种命名**：`session-<uuid>` 和裸 `<uuid>`。两种都在用，
//    所以这里不按名字筛，只看「目录里有没有会话文件」。
//
// ② **文件名带版本号**：实测是 `session.v4.jsonl.zstd`，不是 `session.jsonl.zstd`。
//    为了同时兼容两种，匹配 `session*.jsonl.zstd`。
//
// ③ **同一个会话目录里会同时存在多个世代**（实测某目录里
//    `session.jsonl.zstd` + `session.v3.jsonl.zstd` + `session.v4.jsonl.zstd` 并存，
//    旧世代是升级时留下的）。宿主只读当前世代；两个都读会把同一批事件算两遍。
//    所以「哪个文件算这个会话」由 pickCurrentGeneration 决定，
//    mtime 与 token 两条链路必须用同一个答案。
//
// 本模块刻意不读文件内容、更不解压 zstd：会话活跃度只按天计数，mtime 就是全部信息。
// token 归集需要解压，走 lib/token-index.mjs（它同样只处理当前世代）。
//
// 所有失败都只跳过、不抛错：某个项目目录权限不足、某个文件刚被删，都不该让
// 整张热力图变成错误页 —— 少一个项目的几格远比「首页报错」可接受。

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

// 会话文件：session.jsonl.zstd / session.v4.jsonl.zstd（大小写不敏感，保险）。
const SESSION_FILE = /^session(\.v(\d+))?\.jsonl\.zstd$/i

// <DSH_HOME>/sessions
export function sessionsRootFor(home) {
  return join(home, 'sessions')
}

/**
 * 在一个会话目录的文件名里选出「当前世代」的日志。
 *
 * 版本号最大的优先；没有版本号视作版本 0。这是宿主的行为：升级只追加新世代，
 * 读旧世代会读到被替换前的历史。
 *
 * @param {string[]} names 目录内的文件名
 * @returns {string|null} 选中的文件名；没有会话文件时为 null
 */
export function pickCurrentGeneration(names) {
  let best = null
  for (const name of names) {
    const match = SESSION_FILE.exec(name)
    if (!match) continue
    const version = match[2] === undefined ? 0 : Number(match[2])
    if (best === null || version > best.version) best = { name, version }
  }
  return best === null ? null : best.name
}

/**
 * 遍历会话根目录的两层结构（project / sessionDir）。
 *
 * 只递归固定的两层，不做无界遍历 —— 目录结构由宿主固定，
 * 无界递归只会让一个异常目录把整个首页拖慢。
 *
 * @param {string} root 会话根目录
 * @param {(sessionDir: string, names: string[]) => void} visit 每个会话目录回调一次
 * @returns {void}
 */
function forEachSessionDir(root, visit) {
  if (typeof root !== 'string' || root === '') return

  let projects
  try {
    projects = readdirSync(root, { withFileTypes: true })
  } catch {
    // 目录不存在（从没跑过会话）或不可读 —— 都是「没有数据」，不是错误。
    return
  }

  for (const project of projects) {
    if (!project.isDirectory()) continue
    const projectDir = join(root, project.name)

    let sessions
    try {
      sessions = readdirSync(projectDir, { withFileTypes: true })
    } catch {
      // 单个项目读失败：跳过它，继续扫别的项目。
      continue
    }

    for (const session of sessions) {
      if (!session.isDirectory()) continue
      const sessionDir = join(projectDir, session.name)

      let files
      try {
        files = readdirSync(sessionDir, { withFileTypes: true })
      } catch {
        continue
      }

      const names = files.filter((file) => file.isFile()).map((file) => file.name)
      visit(sessionDir, names)
    }
  }
}

/**
 * 扫描会话根目录，返回每个会话目录的活跃时间（mtime，毫秒）。
 *
 * 每个会话目录只贡献一个 mtime：取当前世代文件的 mtime。多个世代并存时
 * 只看当前世代，与宿主一致。
 *
 * @param {string} root 会话根目录（通常是 <DSH_HOME>/sessions）
 * @returns {number[]} 每个会话一个时间戳；目录不存在 / 读不了时返回空数组
 */
export function scanSessionMtimes(root) {
  const out = []

  forEachSessionDir(root, (sessionDir, names) => {
    const current = pickCurrentGeneration(names)
    // 没有会话文件的目录不算会话（可能是别的插件留下的空目录）。
    if (current === null) return
    try {
      out.push(statSync(join(sessionDir, current)).mtimeMs)
    } catch {
      // 文件在这两次系统调用之间被删了 / 读不了：忽略这一个会话。
    }
  })

  return out
}

/**
 * 列出全部「当前世代」会话日志的绝对路径。
 *
 * token 索引需要这些路径；与 scanSessionMtimes 共用同一套世代选择，
 * 保证两条链路统计的是同一批文件。
 *
 * @param {string} root 会话根目录
 * @returns {string[]} 日志文件路径
 */
export function listSessionLogFiles(root) {
  const out = []
  forEachSessionDir(root, (sessionDir, names) => {
    const current = pickCurrentGeneration(names)
    if (current === null) return
    out.push(join(sessionDir, current))
  })
  return out
}
