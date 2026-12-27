package com.cotton1216.agenthub.ui

import android.content.Context
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.widget.FrameLayout

/**
 * 横向滑动切换 tab 拦截容器：
 * - 横向位移超过 touchSlop 且明显大于纵向位移时拦截，子项收到 ACTION_CANCEL，避免松手误触行点击；
 * - 纵向滚动、下拉刷新与点击交回子 View；
 * - 快甩 fling 或慢速横滑松手超过阈值均可切 tab，一次手势最多触发一次（+1 左滑下一页 / -1 右滑上一页）。
 */
class TabSwipeFrameLayout(ctx: Context) : FrameLayout(ctx) {
    var onSwipeTab: ((delta: Int) -> Unit)? = null

    private val touchSlop = ViewConfiguration.get(ctx).scaledTouchSlop
    private var downX = 0f
    private var downY = 0f
    private var handlingSwipe = false
    private var switchedThisGesture = false

    private val detector = GestureDetector(ctx, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent): Boolean = true

        override fun onFling(e1: MotionEvent?, e2: MotionEvent, velocityX: Float, velocityY: Float): Boolean {
            triggerByDx(e2.x - downX, e2.y - downY)
            return true
        }
    })

    private fun triggerByDx(dx: Float, dy: Float) {
        if (switchedThisGesture) return
        val minPx = context.dp(56).toFloat()
        if (kotlin.math.abs(dx) < minPx || kotlin.math.abs(dx) <= kotlin.math.abs(dy) * 1.2f) return
        switchedThisGesture = true
        onSwipeTab?.invoke(if (dx < 0) 1 else -1)
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = ev.x
                downY = ev.y
                handlingSwipe = false
                switchedThisGesture = false
                detector.onTouchEvent(ev)
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = ev.x - downX
                val dy = ev.y - downY
                if (!handlingSwipe && kotlin.math.abs(dx) > touchSlop && kotlin.math.abs(dx) > kotlin.math.abs(dy) * 1.5f) {
                    handlingSwipe = true
                    parent?.requestDisallowInterceptTouchEvent(true)
                    detector.onTouchEvent(ev)
                    return true
                }
            }
        }
        if (handlingSwipe) return true
        return super.onInterceptTouchEvent(ev)
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        if (handlingSwipe) {
            detector.onTouchEvent(ev)
            if (ev.actionMasked == MotionEvent.ACTION_UP) {
                triggerByDx(ev.x - downX, ev.y - downY)
            }
            if (ev.actionMasked == MotionEvent.ACTION_UP || ev.actionMasked == MotionEvent.ACTION_CANCEL) {
                handlingSwipe = false
                parent?.requestDisallowInterceptTouchEvent(false)
            }
            return true
        }
        return super.onTouchEvent(ev)
    }
}
