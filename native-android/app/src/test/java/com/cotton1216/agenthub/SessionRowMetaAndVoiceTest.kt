package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.SessionRowMeta
import com.cotton1216.agenthub.ui.VoiceHoldLogic
import org.junit.Assert.*
import org.junit.Test

class SessionRowMetaAndVoiceTest {

    @Test
    fun splitPhoneBranchSuffixToSecondLineTag() {
        val parts = SessionRowMeta.splitBranchSuffix("ADP | 项目统筹与合测跟进（接任） · 手机分支")
        assertEquals("ADP | 项目统筹与合测跟进（接任）", parts.title)
        assertEquals("手机分支", parts.branchTag)
    }

    @Test
    fun keepNormalTitleWithoutBranchTag() {
        val parts = SessionRowMeta.splitBranchSuffix("国内自定义Codex大模型方法")
        assertEquals("国内自定义Codex大模型方法", parts.title)
        assertNull(parts.branchTag)

        val exact = SessionRowMeta.splitBranchSuffix("手机分支")
        assertEquals("手机分支", exact.title)
        assertNull(exact.branchTag)
    }

    @Test
    fun neverReturnEmptyTitleWhenStrippingSuffix() {
        val parts = SessionRowMeta.splitBranchSuffix(" · 手机分支")
        assertEquals("· 手机分支", parts.title)
        assertNull(parts.branchTag)
    }

    @Test
    fun voiceGestureZonesResolveToSendCancelOrEdit() {
        val cancel = VoiceHoldLogic.Bounds(20f, 800f, 220f, 880f)
        val edit = VoiceHoldLogic.Bounds(240f, 800f, 440f, 880f)
        assertEquals(VoiceHoldLogic.HoldAction.CANCEL, VoiceHoldLogic.actionAt(120f, 840f, cancel, edit))
        assertEquals(VoiceHoldLogic.HoldAction.EDIT, VoiceHoldLogic.actionAt(340f, 840f, cancel, edit))
        assertEquals(VoiceHoldLogic.HoldAction.SEND, VoiceHoldLogic.actionAt(180f, 400f, cancel, edit))
        // 边界点包含在内，两个区域紧挨时左边界优先取消判定互不串区
        assertEquals(VoiceHoldLogic.HoldAction.EDIT, VoiceHoldLogic.actionAt(241f, 800f, cancel, edit))
    }

    @Test
    fun voiceMergeKeepsCommittedAndPartialWithoutDuplicates() {
        assertEquals("你好", VoiceHoldLogic.mergeVoiceText("", "你好"))
        assertEquals("你好 世界", VoiceHoldLogic.mergeVoiceText("你好", "世界"))
        assertEquals("你好", VoiceHoldLogic.mergeVoiceText("你好 ", "  "))
        assertEquals("第一段 第二段", VoiceHoldLogic.mergeVoiceText(VoiceHoldLogic.mergeVoiceText("", "第一段"), "第二段"))
    }
    @Test
    fun tabSwipeMapsDirectionsAndStopsAtBounds() {
        assertEquals(0, com.cotton1216.agenthub.ui.TabSwipeLogic.selectedIndex("", false))
        assertEquals(1, com.cotton1216.agenthub.ui.TabSwipeLogic.selectedIndex("codex", false))
        assertEquals(4, com.cotton1216.agenthub.ui.TabSwipeLogic.selectedIndex("ruyi", false))
        assertEquals(5, com.cotton1216.agenthub.ui.TabSwipeLogic.selectedIndex("", true))
        // 手指左滑 dx<0 -> 下一个 tab；手指右滑 dx>0 -> 上一个 tab
        assertEquals(1, com.cotton1216.agenthub.ui.TabSwipeLogic.targetIndex(0, -100f, 50f))
        assertEquals(2, com.cotton1216.agenthub.ui.TabSwipeLogic.targetIndex(1, -100f, 50f))
        assertEquals(4, com.cotton1216.agenthub.ui.TabSwipeLogic.targetIndex(3, -100f, 50f))
        assertEquals(5, com.cotton1216.agenthub.ui.TabSwipeLogic.targetIndex(4, -100f, 50f))
        assertEquals(5, com.cotton1216.agenthub.ui.TabSwipeLogic.targetIndex(5, -100f, 50f))
        assertEquals(0, com.cotton1216.agenthub.ui.TabSwipeLogic.targetIndex(0, 100f, 50f))
        assertEquals(3, com.cotton1216.agenthub.ui.TabSwipeLogic.targetIndex(4, 100f, 50f))
        assertEquals(4, com.cotton1216.agenthub.ui.TabSwipeLogic.targetIndex(5, 100f, 50f))
        assertEquals(2, com.cotton1216.agenthub.ui.TabSwipeLogic.targetIndex(2, -20f, 50f))
        assertEquals("" to false, com.cotton1216.agenthub.ui.TabSwipeLogic.stateForIndex(0))
        assertEquals("doubao" to false, com.cotton1216.agenthub.ui.TabSwipeLogic.stateForIndex(2))
        assertEquals("ruyi" to false, com.cotton1216.agenthub.ui.TabSwipeLogic.stateForIndex(4))
        assertEquals("" to true, com.cotton1216.agenthub.ui.TabSwipeLogic.stateForIndex(5))
    }
}
