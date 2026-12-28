package com.cotton1216.agenthub.ui

import android.animation.ValueAnimator
import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.view.View
import android.view.animation.LinearInterpolator
import android.widget.TextView

/**
 * Compere 流光层（原生 Android）。
 * Android 没有 CSS，这里用 Drawable / 自定义 View / GradientDrawable 实现同一套「青紫流光」语言：
 *  - AuroraDrawable：三层柔边径向渐变，做根布局背景（静态，零额外开销）
 *  - FlowLineView：顶栏底部流动光带（小面积重绘）
 *  - flowGradientBg / applyFlowText：主按钮青紫渐变、标题渐变字
 */

private const val FLOW_CYAN = 0xFF22D3EE.toInt()
private const val FLOW_VIOLET = 0xFF7C5CFF.toInt()
private const val FLOW_PINK = 0xFFF472B6.toInt()

fun Context.isNightMode(): Boolean =
    (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

/** 主按钮用的青紫线性渐变底，圆角与现有 roundBg 对齐。 */
fun Context.flowGradientBg(radiusPx: Float, strokeColor: Int? = null, strokeWidthPx: Int = 0): GradientDrawable =
    GradientDrawable(
        GradientDrawable.Orientation.TL_BR,
        intArrayOf(FLOW_CYAN, FLOW_VIOLET)
    ).apply {
        cornerRadius = radiusPx
        if (strokeColor != null && strokeWidthPx > 0) setStroke(strokeWidthPx, strokeColor)
    }

/** 按钮青紫渐变上的深色文字，保证对比度。 */
val flowOnGradientText: Int = Color.parseColor("#04121A")

/** 标题渐变字：文字色 → 青 → 紫，横向铺在控件宽度上。 */
fun TextView.applyFlowText(startColor: Int) {
    paint.shader = null
    post {
        val w = width.toFloat().coerceAtLeast(1f)
        val h = height.toFloat().coerceAtLeast(1f)
        paint.shader = LinearGradient(
            0f, 0f, w, h,
            intArrayOf(startColor, FLOW_CYAN, FLOW_VIOLET),
            floatArrayOf(0f, 0.58f, 1f),
            Shader.TileMode.CLAMP
        )
        invalidate()
    }
}

/** 根布局背景：三层极光，静态绘制。 */
class AuroraDrawable(private val ctx: Context) : Drawable() {

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.DITHER_FLAG)
    private val night = ctx.isNightMode()

    private data class Spot(val fx: Float, val fy: Float, val color: Int, val alpha: Int, val radiusFactor: Float)

    private val spots: List<Spot> = if (night) listOf(
        Spot(0.10f, 0.04f, FLOW_CYAN, 0x44, 0.66f),
        Spot(0.94f, 0.01f, FLOW_VIOLET, 0x3E, 0.62f),
        Spot(0.54f, 0.99f, FLOW_PINK, 0x28, 0.70f)
    ) else listOf(
        Spot(0.08f, 0.02f, 0xFF0684A5.toInt(), 0x2E, 0.60f),
        Spot(0.96f, 0.00f, 0xFF5448E0.toInt(), 0x24, 0.58f),
        Spot(0.50f, 1.00f, 0xFFDB3C8F.toInt(), 0x16, 0.64f)
    )

    override fun draw(canvas: Canvas) {
        val b = bounds
        if (b.isEmpty) return
        val longSide = maxOf(b.width(), b.height()).toFloat()
        for (s in spots) {
            val cx = b.left + b.width() * s.fx
            val cy = b.top + b.height() * s.fy
            val r = longSide * s.radiusFactor
            val core = Color.argb(s.alpha, Color.red(s.color), Color.green(s.color), Color.blue(s.color))
            paint.shader = RadialGradient(
                cx, cy, r,
                intArrayOf(core, Color.TRANSPARENT),
                floatArrayOf(0f, 1f),
                Shader.TileMode.CLAMP
            )
            canvas.drawRect(b, paint)
        }
    }

    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(colorFilter: android.graphics.ColorFilter?) {}
    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
}

/** 顶栏底部流动光带：一条渐变高光在整宽上匀速掠过。 */
class FlowLineView(context: Context, heightPx: Int = 3) : View(context) {

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var phase = 0f
    private val animator = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 4600
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            phase = it.animatedValue as Float
            invalidate()
        }
    }

    init {
        layoutParams = layoutParams ?: android.view.ViewGroup.LayoutParams(
            android.view.ViewGroup.LayoutParams.MATCH_PARENT, heightPx
        )
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (!animator.isStarted) animator.start()
    }

    override fun onDetachedFromWindow() {
        animator.cancel()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat()
        val h = height.toFloat()
        if (w <= 0f || h <= 0f) return
        val band = w * 0.34f
        val cx = -band + (w + band * 2f) * phase
        paint.shader = LinearGradient(
            cx - band, 0f, cx + band, 0f,
            intArrayOf(Color.TRANSPARENT, FLOW_CYAN, FLOW_VIOLET, Color.TRANSPARENT),
            floatArrayOf(0f, 0.34f, 0.70f, 1f),
            Shader.TileMode.CLAMP
        )
        canvas.drawRect(0f, 0f, w, h, paint)
    }
}
