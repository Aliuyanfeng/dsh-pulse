// lib/config.mjs — dsh-pulse 配置层（纯函数模块，无任何依赖）
//
// 职责：
//   - 默认配置（DEFAULT_CONFIG）
//   - 磁盘配置迁移（migrateConfig）：脏数据回退默认值、未知字段丢弃
//   - 外部输入校验（sanitizeConfig）：字段白名单 + 类型断言
//
// 本插件有两个字段（开关 + 默认指标），仍走与 dsh-soul 相同的两步：
//   migrateConfig  —— 磁盘 → 内存（永不抛错）
//   sanitizeConfig —— 请求体 → 补丁（把错误交还调用方，不静默吞掉）
// 两条路径分开的原因：磁盘上的脏数据必须能启动（回退默认），而用户/客户端提交的
// 脏数据必须被拒绝（否则「我明明关了，怎么又开了」会变成一道猜谜题）。

import { METRIC_SESSIONS, METRIC_TOKENS } from './activity.mjs'

// heatmapEnabled 默认 **true**。
//
// 这是本插件唯一的功能：默认关等于装了一个空插件，用户装完会以为坏了。
// 不想要的人可以在设置页关掉（关掉后槽位真的注销、不发请求、不扫目录）。
//
// metric 是「打开时默认显示哪个指标」。会话数成本最低（只 stat），所以默认它；
// token 视图需要后台索引，让用户主动切过去更诚实。
//
// overviewEnabled 是「活动概览」栅格（会话数 / 消息数 / Token / 连续天数等）的开关，
// 语义与热力图开关完全一致：关闭时概览槽位注销、不发请求、不跑索引。
export const DEFAULT_CONFIG = {
  heatmapEnabled: true,
  metric: METRIC_SESSIONS,
  overviewEnabled: true
}

// 配置字段全集。写入时按这张表过滤，未知字段不落盘。
export const CONFIG_KEYS = Object.keys(DEFAULT_CONFIG)

// 合法指标集合。非法值一律回退默认，不做「猜用户想要哪个」。
export const METRIC_VALUES = [METRIC_SESSIONS, METRIC_TOKENS]

// 迁移磁盘上的历史配置。
//
// 规则与 dsh-soul 一致：
//   - 非对象 / 缺字段 → 默认值
//   - 布尔脏数据（"true" / 1 / null）→ 回退默认值，不做隐式转换
//   - 未知字段丢弃（本插件版本里没有别的键，留着只会让配置文件越来越像垃圾场）
export function migrateConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_CONFIG }

  const config = { ...DEFAULT_CONFIG }
  if (typeof raw.heatmapEnabled === 'boolean') config.heatmapEnabled = raw.heatmapEnabled
  if (typeof raw.overviewEnabled === 'boolean') config.overviewEnabled = raw.overviewEnabled
  if (METRIC_VALUES.includes(raw.metric)) config.metric = raw.metric
  return config
}

// 校验外部传入的配置补丁，返回 { patch, errors }：
//   - patch：通过校验的字段补丁（仅含白名单字段）
//   - errors：被拒绝字段的原因表；非空时调用方应整单拒绝本次写入
//
// 只接受显式布尔。写成 `value === true` 会把字符串 "false" 当成开启，
// 写成 `!value` 会把 null 当成关闭 —— 两种都是静默改变用户意图，不如报错。
export function sanitizeConfig(raw) {
  const patch = {}
  const errors = {}

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { patch, errors: { _: '配置必须是一个 JSON 对象' } }
  }

  if ('heatmapEnabled' in raw) {
    if (typeof raw.heatmapEnabled === 'boolean') {
      patch.heatmapEnabled = raw.heatmapEnabled
    } else {
      errors.heatmapEnabled = '必须为布尔值（true / false）'
    }
  }

  if ('overviewEnabled' in raw) {
    if (typeof raw.overviewEnabled === 'boolean') {
      patch.overviewEnabled = raw.overviewEnabled
    } else {
      errors.overviewEnabled = '必须为布尔值（true / false）'
    }
  }

  if ('metric' in raw) {
    if (METRIC_VALUES.includes(raw.metric)) {
      patch.metric = raw.metric
    } else {
      errors.metric = `必须为 ${METRIC_VALUES.join(' 或 ')}`
    }
  }

  return { patch, errors }
}
