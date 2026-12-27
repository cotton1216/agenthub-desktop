package com.cotton1216.agenthub

import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.fragment.app.FragmentActivity
import com.cotton1216.agenthub.ui.isNight

/** 兼容壳 Activity：托管 AutomationsFragment，保留旧 Intent 跳转可用；主入口已移至首页底部导航「定时」Tab。 */
class AutomationsActivity : FragmentActivity() {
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
            supportFragmentManager.beginTransaction()
                .replace(container.id, AutomationsFragment(showBack = true))
                .commitNowAllowingStateLoss()
        }
    }
}
