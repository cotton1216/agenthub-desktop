package com.cotton1216.agenthub.ui

import android.content.Context
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.widget.FrameLayout

/**
 * 横向滑动切换 tab 容器：
 * - 兼容原有离散 `onSwipeTab` 回调；
 * - 开启 `useSmoothDrag` 并设置 `dragListener` 后，拖动全程回调跟手位移与速度，由外部渲染平滑跟手平移/指示器与切页回弹。
 */
class TabSwipeFrameLayout(ctx: Context) : FrameLayout(ctx) {
    interface DragListener {
        fun onSwipeDragStart()
        fun onSwipeDrag(deltaX: Float)
        fun onSwipeDragEnd(deltaX: Float, velocityX: Float, isCancel: Boolean)
    }

    var onSwipeTab: ((delta: Int) -> Unit)? = null
    var useSmoothDrag: Boolean = false
    var dragListener: DragListener? = null

    private val touchSlop = ViewConfiguration.get(ctx).scaledTouchSlop
    private var downX = 0f
    private var downY = 0f
    private var lastDx = 0f
    private var handlingSwipe = false
    private var switchedThisGesture = false
    private var velocityTracker: VelocityTracker? = null

    private val detector = GestureDetector(ctx, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent): Boolean = true

        override fun onFling(e1: MotionEvent?, e2: MotionEvent, velocityX: Float, velocityY: Float): Boolean {
            if (!useSmoothDrag) triggerByDx(e2.x - downX, e2.y - downY)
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
                lastDx = 0f
                handlingSwipe = false
                switchedThisGesture = false
                detector.onTouchEvent(ev)
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = ev.x - downX
                val dy = ev.y - downY
                if (!handlingSwipe && kotlin.math.abs(dx) > touchSlop && kotlin.math.abs(dx) > kotlin.math.abs(dy) * 1.5f) {
                    handlingSwipe = true
                    lastDx = dx
                    parent?.requestDisallowInterceptTouchEvent(true)
                    if (useSmoothDrag) dragListener?.onSwipeDragStart()
                    return true
                }
            }
        }
        if (handlingSwipe) return true
        return super.onInterceptTouchEvent(ev)
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        if (handlingSwipe) {
            if (!useSmoothDrag) detector.onTouchEvent(ev)
            when (ev.actionMasked) {
                MotionEvent.ACTION_MOVE -> {
                    lastDx = ev.x - downX
                    if (useSmoothDrag) dragListener?.onSwipeDrag(lastDx)
                }
                MotionEvent.ACTION_UP -> {
                    val vt = velocityTracker ?: VelocityTracker.obtain()
                    vt.addMovement(ev)
                    vt.computeCurrentVelocity(1000)
                    val vx = vt.xVelocity
                    vt.recycle()
                    velocityTracker = null
                    if (useSmoothDrag) {
                        dragListener?.onSwipeDragEnd(lastDx, vx, false)
                    } else {
                        triggerByDx(ev.x - downX, ev.y - downY)
                    }
                    handlingSwipe = false
                    parent?.requestDisallowInterceptTouchEvent(false)
                }
                MotionEvent.ACTION_CANCEL -> {
                    if (useSmoothDrag) dragListener?.onSwipeDragEnd(lastDx, 0f, true)
                    velocityTracker?.recycle()
                    velocityTracker = null
                    handlingSwipe = false
                    parent?.requestDisallowInterceptTouchEvent(false)
                }
            }
            return true
        }
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
            velocityTracker?.recycle()
            velocityTracker = VelocityTracker.obtain()
            velocityTracker?.addMovement(ev)
        } else {
            velocityTracker?.addMovement(ev)
        }
        return super.onTouchEvent(ev)
    }
}
