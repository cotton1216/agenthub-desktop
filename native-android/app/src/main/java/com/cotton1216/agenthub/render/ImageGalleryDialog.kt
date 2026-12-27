package com.cotton1216.agenthub.render

import android.app.Dialog
import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import androidx.viewpager2.widget.ViewPager2
import com.bumptech.glide.Glide
import com.bumptech.glide.load.engine.DiskCacheStrategy
import com.bumptech.glide.request.target.CustomTarget
import com.bumptech.glide.request.transition.Transition
import com.cotton1216.agenthub.net.HubClient
import com.cotton1216.agenthub.ui.dp
import com.cotton1216.agenthub.ui.roundBg
import com.github.chrisbanes.photoview.PhotoView
import org.json.JSONObject

/**
 * 全屏图片浏览器：ViewPager2 左右滑动切换 + PhotoView 双指缩放/双击放大/拖动平移。
 * 单击图片或黑底区域、点右上角关闭按钮或返回键关闭。
 */
object ImageGalleryDialog {

    fun show(ctx: Context, sessionId: String, images: List<String>, startIndex: Int) {
        val items = images.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        if (items.isEmpty()) return
        val initial = startIndex.coerceIn(0, items.size - 1)

        val dialog = Dialog(ctx, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.window?.setBackgroundDrawableResource(android.R.color.black)
        dialog.setCancelable(true)
        dialog.setCanceledOnTouchOutside(true)

        val root = FrameLayout(ctx).apply { setBackgroundColor(Color.BLACK) }
        val counterTv = TextView(ctx).apply {
            textSize = 13f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(ctx.dp(12), ctx.dp(5), ctx.dp(12), ctx.dp(5))
            background = roundBg(Color.argb(140, 0, 0, 0), ctx.dp(14).toFloat())
            text = "${initial + 1} / ${items.size}"
            visibility = if (items.size > 1) View.VISIBLE else View.GONE
        }
        val hintTv = TextView(ctx).apply {
            textSize = 12f
            setTextColor(Color.argb(210, 220, 220, 220))
            text = if (items.size > 1) "双指缩放 · 双击放大 · 左右滑动切换" else "双指缩放 · 双击放大"
        }

        val pager = ViewPager2(ctx).apply {
            orientation = ViewPager2.ORIENTATION_HORIZONTAL
            offscreenPageLimit = 1
            adapter = GalleryAdapter(ctx, sessionId, items) { dialog.dismiss() }
            setCurrentItem(initial, false)
            registerOnPageChangeCallback(object : ViewPager2.OnPageChangeCallback() {
                override fun onPageSelected(position: Int) {
                    counterTv.text = "${position + 1} / ${items.size}"
                }
            })
        }

        val closeBtn = TextView(ctx).apply {
            text = "✕"
            textSize = 20f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            background = roundBg(Color.argb(110, 40, 40, 40), ctx.dp(20).toFloat())
            setOnClickListener { dialog.dismiss() }
        }

        // PhotoView 缩放时会启用硬件层，给浮层显式 elevation 确保关闭/序号始终盖在缩放图片之上
        closeBtn.elevation = ctx.dp(8).toFloat()
        counterTv.elevation = ctx.dp(8).toFloat()
        hintTv.elevation = ctx.dp(8).toFloat()

        root.addView(pager, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(closeBtn, FrameLayout.LayoutParams(ctx.dp(40), ctx.dp(40), Gravity.TOP or Gravity.END).apply {
            topMargin = ctx.dp(16)
            rightMargin = ctx.dp(16)
        })
        root.addView(counterTv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
            bottomMargin = ctx.dp(34)
        })
        root.addView(hintTv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
            bottomMargin = ctx.dp(74)
        })

        val hideHintRunnable = Runnable { if (dialog.isShowing) hintTv.visibility = View.GONE }
        root.postDelayed(hideHintRunnable, 3200)
        dialog.setOnDismissListener { root.removeCallbacks(hideHintRunnable) }

        dialog.setContentView(root)
        dialog.show()
    }

    private class PageVH(val frame: FrameLayout, val photoView: PhotoView, val loading: TextView) : RecyclerView.ViewHolder(frame) {
        var target: CustomTarget<Drawable>? = null
    }

    private class GalleryAdapter(
        private val ctx: Context,
        private val sessionId: String,
        private val items: List<String>,
        private val onClose: () -> Unit
    ) : RecyclerView.Adapter<PageVH>() {

        private fun cancelTarget(vh: PageVH) {
            vh.target?.let { Glide.with(vh.photoView).clear(it) }
            vh.target = null
        }

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): PageVH {
            val frame = FrameLayout(ctx).apply {
                setBackgroundColor(Color.BLACK)
                layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            }
            val pv = PhotoView(ctx).apply {
                scaleType = ImageView.ScaleType.FIT_CENTER
                setScaleLevels(1f, 2.5f, 5f)
            }
            pv.setOnPhotoTapListener { _, _, _ -> onClose() }
            pv.setOnOutsidePhotoTapListener { _ -> onClose() }
            frame.addView(pv, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            val loading = TextView(ctx).apply {
                textSize = 14f
                gravity = Gravity.CENTER
                setTextColor(Color.argb(210, 230, 230, 230))
                isClickable = false
                setPadding(ctx.dp(16), ctx.dp(8), ctx.dp(16), ctx.dp(8))
            }
            frame.addView(loading, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
            return PageVH(frame, pv, loading)
        }

        override fun getItemCount(): Int = items.size

        override fun onBindViewHolder(holder: PageVH, position: Int) {
            bindImage(holder, items[position])
        }

        override fun onViewRecycled(holder: PageVH) {
            cancelTarget(holder)
            holder.photoView.setImageDrawable(null)
            super.onViewRecycled(holder)
        }

        private fun bindImage(vh: PageVH, src: String) {
            cancelTarget(vh)
            vh.photoView.tag = src
            vh.photoView.setScaleType(ImageView.ScaleType.FIT_CENTER)
            vh.loading.isClickable = false
            vh.loading.text = "图片加载中…"
            vh.loading.visibility = View.VISIBLE

            fun showBitmapDrawable(d: Drawable) {
                if (vh.photoView.tag != src) return
                vh.photoView.setImageDrawable(d)
                vh.loading.visibility = View.GONE
                vh.loading.isClickable = false
            }

            fun onFail(msg: String) {
                if (vh.photoView.tag != src) return
                vh.loading.text = "$msg，点击重试"
                vh.loading.setOnClickListener { bindImage(vh, src) }
                vh.loading.isClickable = true
            }

            when {
                src.startsWith("http://") || src.startsWith("https://") -> {
                    val metrics = ctx.resources.displayMetrics
                    val maxW = (metrics.widthPixels * 1.5f).toInt().coerceAtLeast(metrics.widthPixels)
                    val maxH = (metrics.heightPixels * 1.5f).toInt().coerceAtLeast(metrics.heightPixels)
                    val t = object : CustomTarget<Drawable>(maxW, maxH) {
                        override fun onResourceReady(resource: Drawable, transition: Transition<in Drawable>?) {
                            showBitmapDrawable(resource)
                        }
                        override fun onLoadFailed(errorDrawable: Drawable?) {
                            onFail("图片加载失败")
                        }
                        override fun onLoadCleared(placeholder: Drawable?) {}
                    }
                    vh.target = t
                    Glide.with(vh.photoView).load(src).fitCenter().diskCacheStrategy(DiskCacheStrategy.ALL).into(t)
                }
                src.startsWith("data:image/") -> {
                    val bmp = decodeDataUrl(src)
                    if (bmp != null) showBitmapDrawable(BitmapDrawable(ctx.resources, bmp)) else onFail("图片解码失败")
                }
                else -> {
                    HubClient.get(ctx).rpc("mwAgentSessionImage", JSONObject().put("src", src).put("sessionId", sessionId)) { res ->
                        val dataUrl = res.getOrNull()?.optString("dataUrl").orEmpty()
                        vh.photoView.post {
                            if (vh.photoView.tag != src) return@post
                            if (dataUrl.startsWith("data:image/")) {
                                val bmp = decodeDataUrl(dataUrl)
                                if (bmp != null) showBitmapDrawable(BitmapDrawable(ctx.resources, bmp)) else onFail("图片解码失败")
                            } else {
                                onFail("图片暂不可用")
                            }
                        }
                    }
                }
            }
        }

        private fun decodeDataUrl(dataUrl: String) = try {
            val idx = dataUrl.indexOf("base64,")
            if (idx < 0) null else {
                val bytes = Base64.decode(dataUrl.substring(idx + 7), Base64.DEFAULT)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            }
        } catch (_: Exception) { null }
    }
}
