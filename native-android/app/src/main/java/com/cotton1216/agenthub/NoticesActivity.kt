package com.cotton1216.agenthub

import android.os.Bundle
import android.view.View
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.fragment.app.FragmentActivity
import com.cotton1216.agenthub.ui.isNight

/** 通知与同步记录页：从「我的」进入，低频查看，不再占底部导航位。 */
class NoticesActivity : FragmentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val container = FrameLayout(this).apply { id = View.generateViewId() }
        setContentView(container)
        ViewCompat.setOnApplyWindowInsetsListener(container) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(0, bars.top, 0, bars.bottom)
            WindowCompat.getInsetsController(window, v).isAppearanceLightStatusBars = !isNight()
            WindowCompat.getInsetsController(window, v).isAppearanceLightNavigationBars = !isNight()
            insets
        }
        if (savedInstanceState == null) {
            val frag = NoticesFragment().apply { arguments = Bundle().apply { putBoolean("showBack", true) } }
            supportFragmentManager.beginTransaction()
                .replace(container.id, frag)
                .commitNowAllowingStateLoss()
        }
    }
}
