package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.TabSwipeLogic
import org.junit.Assert.*
import org.junit.Test

class TabSwipeLogicGestureTest {
    @Test
    fun `中间区域阻尼平滑首尾橡皮筋衰减`() {
        assertEquals(-100f, TabSwipeLogic.rubberBandDx(-100f, 1080, atStart = false, atEnd = false), 0.01f)
        assertEquals(25f, TabSwipeLogic.rubberBandDx(100f, 1080, atStart = true, atEnd = false), 0.01f)
        assertEquals(-25f, TabSwipeLogic.rubberBandDx(-100f, 1080, atStart = false, atEnd = true), 0.01f)
    }

    @Test
    fun `松手切页支持位移阈值与快速甩动且首尾不越界`() {
        val w = 1080
        // 慢速短距离拖动不切页（<16% 页宽 ≈ 172px）
        assertEquals(0, TabSwipeLogic.targetIndexForDrag(0, 6, dxPx = -90f, velocityX = 0f, widthPx = w))
        // 达到位移阈值切下一页
        assertEquals(1, TabSwipeLogic.targetIndexForDrag(0, 6, dxPx = -200f, velocityX = 0f, widthPx = w))
        // 快速甩动即使位移不大也切页（需与甩动方向一致的拖动位移）
        assertEquals(2, TabSwipeLogic.targetIndexForDrag(1, 6, dxPx = -60f, velocityX = -1600f, widthPx = w))
        assertEquals(0, TabSwipeLogic.targetIndexForDrag(1, 6, dxPx = 60f, velocityX = 1600f, widthPx = w))
        // 反向残余位移 + 反向速度不误切页（如先左拖再向右甩回）
        assertEquals(1, TabSwipeLogic.targetIndexForDrag(1, 6, dxPx = -40f, velocityX = 1600f, widthPx = w))
        assertEquals(1, TabSwipeLogic.targetIndexForDrag(1, 6, dxPx = 40f, velocityX = -1600f, widthPx = w))
        // 首屏右滑、尾屏左滑不循环
        assertEquals(0, TabSwipeLogic.targetIndexForDrag(0, 6, dxPx = 400f, velocityX = 2000f, widthPx = w))
        assertEquals(5, TabSwipeLogic.targetIndexForDrag(5, 6, dxPx = -400f, velocityX = -2000f, widthPx = w))
    }

    @Test
    fun `指示器进度左滑前进右滑后退且夹在合法范围`() {
        assertEquals(0f, TabSwipeLogic.indicatorProgress(0, 6, 0f, 1080), 0.001f)
        assertTrue(TabSwipeLogic.indicatorProgress(0, 6, -200f, 1080) > 0f)
        assertEquals(0f, TabSwipeLogic.indicatorProgress(0, 6, 300f, 1080), 0.001f)
        assertEquals(5f, TabSwipeLogic.indicatorProgress(5, 6, -500f, 1080), 0.001f)
    }
}
