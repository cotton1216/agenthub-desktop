package com.cotton1216.agenthub.ui

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import com.cotton1216.agenthub.R

fun Context.dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()
fun Context.colorRes(resId: Int): Int = androidx.core.content.ContextCompat.getColor(this, resId)

fun roundBg(color: Int, radiusPx: Float, strokeColor: Int? = null, strokeWidthPx: Int = 0): GradientDrawable =
    GradientDrawable().apply {
        setColor(color)
        cornerRadius = radiusPx
        if (strokeColor != null && strokeWidthPx > 0) setStroke(strokeWidthPx, strokeColor)
    }

fun vmatchWrap(top: Int = 0, bottom: Int = 0, left: Int = 0, right: Int = 0): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
        setMargins(left, top, right, bottom)
    }

fun wrapWrap(left: Int = 0, top: Int = 0, right: Int = 0, bottom: Int = 0): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
        setMargins(left, top, right, bottom)
    }

fun Context.makePill(text: String, bgColor: Int, textColor: Int): TextView = TextView(this).apply {
    this.text = text
    textSize = 11f
    setTextColor(textColor)
    setBackground(roundBg(bgColor, dp(9).toFloat()))
    val padH = dp(7)
    setPadding(padH, dp(2), padH, dp(2))
    setTypeface(typeface, Typeface.BOLD)
}

fun agentPillColors(type: String): Pair<Int, Int> = when (type.lowercase()) {
    "codex" -> Color.parseColor("#3B82F6") to Color.parseColor("#1D4ED8")
    "doubao" -> Color.parseColor("#22C55E") to Color.parseColor("#15803D")
    "workbuddy" -> Color.parseColor("#F59E0B") to Color.parseColor("#B45309")
    "ruyi", "dsh" -> Color.parseColor("#A855F7") to Color.parseColor("#7E22CE")
    else -> Color.parseColor("#6B7280") to Color.parseColor("#374151")
}

fun agentLabel(type: String): String = when (type.lowercase()) {
    "codex" -> "Codex"
    "doubao" -> "豆包"
    "workbuddy" -> "WorkBuddy"
    "ruyi" -> "如意"
    "dsh" -> "如意"
    else -> type.ifEmpty { "Agent" }
}

fun Context.withAlpha(color: Int, alpha: Int): Int = Color.argb(alpha, Color.red(color), Color.green(color), Color.blue(color))

fun Context.makeIconText(symbol: String, size: Float = 20f, color: Int = colorRes(R.color.ah_text)): TextView = TextView(this).apply {
    text = symbol
    textSize = size
    setTextColor(color)
    gravity = android.view.Gravity.CENTER
    val pad = dp(6)
    setPadding(pad, dp(4), pad, dp(4))
}

fun Context.isNight(): Boolean =
    (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

fun Context.codeBgColor(): Int = if (isNight()) Color.parseColor("#0D1117") else Color.parseColor("#1E2430")
fun Context.codeTextColor(): Int = Color.parseColor("#E6EDF3")

fun androidx.fragment.app.Fragment.dp(v: Int): Int = requireContext().dp(v)
fun androidx.fragment.app.Fragment.colorRes(resId: Int): Int = requireContext().colorRes(resId)

fun layoutParams(): LinearLayout.LayoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
