package com.cotton1216.agenthub.ui

import android.content.Context
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.widget.FrameLayout

/**
 * 横向滑动切换 tab 容器：
 * - 开启 `useSmoothDrag` 并设置 `dragListener` 后，拖动全程回调跟手位移与真实速度；
 * - 位移从触发横向锁定的锚点起算（扣除 touchSlop 距离，拦截瞬间不跳变）；
 * - VelocityTracker 只在 onInterceptTouchEvent 统一喂点（覆盖每次 MOVE），不再丢失拖动中后段轨迹。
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
    private var anchorX = 0f
    private var lastDx = 0f
    private var handlingSwipe = false
    private var velocityTracker: VelocityTracker? = null

    private fun track(ev: MotionEvent) {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
            velocityTracker?.recycle()
            velocityTracker = VelocityTracker.obtain()
        }
        velocityTracker?.addMovement(ev)
    }

    private fun recycleTracker() {
        velocityTracker?.recycle()
        velocityTracker = null
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        track(ev)
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = ev.x
                downY = ev.y
                anchorX = ev.x
                lastDx = 0f
                handlingSwipe = false
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = ev.x - downX
                val dy = ev.y - downY
                if (!handlingSwipe && kotlin.math.abs(dx) > touchSlop && kotlin.math.abs(dx) > kotlin.math.abs(dy) * 1.5f) {
                    handlingSwipe = true
                    anchorX = ev.x
                    lastDx = 0f
                    parent?.requestDisallowInterceptTouchEvent(true)
                    if (useSmoothDrag) dragListener?.onSwipeDragStart()
                    return true
                }
            }
            MotionEvent.ACTION_POINTER_DOWN -> {
                // 拖动中落下第二根手指容易瞬时跳变，直接按取消收尾
                if (handlingSwipe && useSmoothDrag) {
                    dragListener?.onSwipeDragEnd(lastDx, 0f, true)
                }
                handlingSwipe = false
                parent?.requestDisallowInterceptTouchEvent(false)
            }
        }
        return handlingSwipe || super.onInterceptTouchEvent(ev)
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        if (handlingSwipe) {
            when (ev.actionMasked) {
                MotionEvent.ACTION_MOVE -> {
                    lastDx = ev.x - anchorX
                    if (useSmoothDrag) dragListener?.onSwipeDrag(lastDx)
                }
                MotionEvent.ACTION_UP -> {
                    val vt = velocityTracker
                    var vx = 0f
                    if (vt != null) {
                        vt.computeCurrentVelocity(1000, 6000f)
                        vx = vt.xVelocity
                    }
                    recycleTracker()
                    handlingSwipe = false
                    if (useSmoothDrag) {
                        dragListener?.onSwipeDragEnd(lastDx, vx, false)
                    } else {
                        val dx = ev.x - downX
                        val dy = ev.y - downY
                        if (kotlin.math.abs(dx) >= context.dp(56).toFloat() && kotlin.math.abs(dx) > kotlin.math.abs(dy) * 1.2f) {
                            onSwipeTab?.invoke(if (dx < 0) 1 else -1)
                        }
                    }
                    parent?.requestDisallowInterceptTouchEvent(false)
                }
                MotionEvent.ACTION_CANCEL -> {
                    recycleTracker()
                    val wasSmooth = useSmoothDrag
                    val dx = lastDx
                    handlingSwipe = false
                    if (wasSmooth) dragListener?.onSwipeDragEnd(dx, 0f, true)
                    parent?.requestDisallowInterceptTouchEvent(false)
                }
            }
            return true
        }
        return super.onTouchEvent(ev)
    }

    override fun onDetachedFromWindow() {
        recycleTracker()
        handlingSwipe = false
        super.onDetachedFromWindow()
    }
}
