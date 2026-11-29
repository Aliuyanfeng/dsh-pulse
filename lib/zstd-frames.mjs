// lib/zstd-frames.mjs — Zstandard 拼接帧的结构扫描（只读字节，不解压）
//
// 会话日志是「多个独立 zstd 帧首尾相接」的容器（宿主
// packages/session/session-persistence-jsonl/src/zstd.ts 的 scanZstdFrames 就是
// 这个格式的权威定义）：第一帧只有一行 header，之后每次批量追加写入一帧。
//
// 为什么不能直接对整个文件调用 zstdDecompress：
//   1. Node 的一次性解压只吃**一帧**，多帧输入会抛 "Unknown frame descriptor"；
//   2. 我们需要「按帧续读」——文件末尾可能正在被写入（torn 尾帧），
//      这时只能消费到最后一个完整帧，下次从它的 end 继续。
//
// 本模块只做结构扫描，不解压，所以可以在毫秒级判断「文件里有哪些完整帧」。
// 帧格式（RFC 8878 §3.1.1）：
//   magic(4) | frame_header_descriptor(1) | [window_descriptor] | [dict_id] |
//   [frame_content_size] | 若干 block | [content_checksum(4)]

// Zstandard 帧魔数的小端字节：28 B5 2F FD。
export const ZSTD_MAGIC_LE = 0xfd2fb528

// 结构损坏的错误码。调用方用 `error.code === FRAME_SCAN_CORRUPT` 区分
// 「这个文件读不了」与「这个文件没有数据」——两者对热力图意味着不同的处理。
export const FRAME_SCAN_CORRUPT = 'corrupt'

/**
 * 找出 buffer 中所有**结构完整**的帧区间。
 *
 * @param {Buffer} buffer 会话日志的完整字节（或任意前缀）
 * @returns {{frames: Array<{start: number, end: number}>, tornStart: number|null}}
 *   frames 为按文件顺序的完整帧；tornStart 非 null 表示末尾有一个被写入中断的帧，
 *   它从该偏移开始，调用方应从那里续读。
 * @throws 结构非法（魔数错、保留位被置位、保留 block 类型）时抛错，
 *   调用方应把它当成「这个文件读不了」而不是「没有数据」。
 */
export function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0

  while (offset < buffer.length) {
    const start = offset
    // 不足 4 字节连魔数都读不全：尾部被截断。
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC_LE) {
      const error = new Error(`invalid zstd frame magic at byte ${offset}`)
      error.code = FRAME_SCAN_CORRUPT
      throw error
    }
    offset += 4

    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    // bit3 / bit4 是保留位，必须为 0。
    if ((descriptor & 0x18) !== 0) {
      const error = new Error(`reserved zstd frame-header bit at byte ${offset - 1}`)
      error.code = FRAME_SCAN_CORRUPT
      throw error
    }

    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0
      ? (singleSegment ? 1 : 0)
      : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes

    // block 循环：每块 3 字节头（last|type|size），RLE 块只占 1 字节负载。
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) {
        const error = new Error(`reserved zstd block type at byte ${offset - 3}`)
        error.code = FRAME_SCAN_CORRUPT
        throw error
      }
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }

    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
  }

  return { frames, tornStart: null }
}
