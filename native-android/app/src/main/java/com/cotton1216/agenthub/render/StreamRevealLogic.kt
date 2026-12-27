package com.cotton1216.agenthub.render

/**
 * 流式裁剪揭示的纯计算逻辑（不依赖 Android View，可 JVM 单测）。
 * 设计目标：卡片全文只渲染一次，流式过程只沿「整行下沿」移动绘制裁剪边界，
 * 不触发 Markdown 重解析、不触发 requestLayout，因此字号/粗体/气泡高度绝不跳变。
 */
object StreamRevealLogic {
    /** 规范化候选行下沿：保留 (0, maxHeight] 内的值并升序去重，保证最后一点为 maxHeight。 */
    fun sortedCheckpoints(rawBottoms: List<Int>, maxHeight: Int): List<Int> {
        if (maxHeight <= 0) return emptyList()
        val cleaned = rawBottoms.filter { it in 1..maxHeight }.distinct().sorted().toMutableList()
        if (cleaned.lastOrNull() != maxHeight) cleaned.add(maxHeight)
        return cleaned
    }

    /** 续播时的起始检查点下标：不早于 resumeFromHeight 对应的最后一个已完整揭示行；新消息默认 0。 */
    fun startIndex(checkpoints: List<Int>, resumeFromHeight: Int?): Int {
        if (checkpoints.isEmpty()) return 0
        val resume = resumeFromHeight ?: return 0
        var best = 0
        for (i in checkpoints.indices) {
            if (checkpoints[i] <= resume) best = i else break
        }
        return best
    }

    /** 进度 [0,1] -> 裁剪底边高度，只返回离散的行下沿检查点，保证字符永远不会被横向切半。 */
    fun clipHeightForProgress(checkpoints: List<Int>, startIndex: Int, progress: Float): Int {
        if (checkpoints.isEmpty()) return 0
        val last = checkpoints.size - 1
        val start = startIndex.coerceIn(0, last)
        val p = progress.coerceIn(0f, 1f)
        val idx = (start + (last - start) * p).toInt().coerceIn(start, last)
        return checkpoints[idx]
    }

    /** 按剩余揭示行数给出平滑且干脆的时长（约 60ms/行，限制在 240~1500ms）。 */
    fun durationMsForRemainingLines(remainingLines: Int): Long {
        return (remainingLines.coerceAtLeast(1) * 60L).coerceIn(240L, 1500L)
    }
}
