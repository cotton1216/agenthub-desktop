package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.ModelBrandIcon
import com.cotton1216.agenthub.ui.SessionListAndChatLogic
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelBrandIconTest {
    @Test
    fun brandKeyMatchesVendorFromMixedModelIds() {
        assertEquals("openai", ModelBrandIcon.keyFor("gpt-5.2-codex"))
        assertEquals("openai", ModelBrandIcon.keyFor("aiServer/o3"))
        assertEquals("deepseek", ModelBrandIcon.keyFor("aiServer/deepseek-v4-pro"))
        assertEquals("gemini", ModelBrandIcon.keyFor("custom/gemini-3.8-flash"))
        assertEquals("claude", ModelBrandIcon.keyFor("anthropic/claude-sonnet-4-5"))
        assertEquals("qwen", ModelBrandIcon.keyFor("Qwen3-32B"))
        assertEquals("generic", ModelBrandIcon.keyFor("unknown-local-model"))
    }

    @Test
    fun shortLabelStripsProviderPrefixAndSwitchSupportIsScoped() {
        assertEquals("deepseek-v4-pro", ModelBrandIcon.shortLabel("aiServer/deepseek-v4-pro"))
        assertEquals("gpt-5.2-codex", ModelBrandIcon.shortLabel("gpt-5.2-codex"))
        assertTrue(SessionListAndChatLogic.supportsModelSwitch("codex"))
        assertTrue(SessionListAndChatLogic.supportsModelSwitch("ruyi"))
        assertFalse(SessionListAndChatLogic.supportsModelSwitch("doubao"))
        assertFalse(SessionListAndChatLogic.supportsModelSwitch("workbuddy"))
    }
}
