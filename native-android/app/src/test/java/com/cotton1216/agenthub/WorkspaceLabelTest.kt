package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.WorkspaceLabel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkspaceLabelTest {
    @Test
    fun `mac and linux paths return leaf and tail`() {
        val p = "/Users/binny/workspace-sdd/agenthub-desktop"
        assertTrue(WorkspaceLabel.isShowable(p))
        assertEquals("agenthub-desktop", WorkspaceLabel.shortName(p))
        assertEquals("/workspace-sdd/agenthub-desktop", WorkspaceLabel.tailPath(p))
        assertEquals("agenthub-desktop", WorkspaceLabel.shortName(p + "/"))
    }

    @Test
    fun `windows backslash paths are supported without changing full path`() {
        val p = "D:\\work\\agent-hub\\"
        assertTrue(WorkspaceLabel.isShowable(p))
        assertEquals("agent-hub", WorkspaceLabel.shortName(p))
        assertEquals("D:\\work\\agent-hub", WorkspaceLabel.tailPath(p))
        assertEquals(p, WorkspaceLabel.normalize(p))
    }

    @Test
    fun `home directory uses user folder name`() {
        assertEquals("binny", WorkspaceLabel.shortName("/Users/binny"))
        assertEquals("/Users/binny", WorkspaceLabel.tailPath("/Users/binny"))
    }

    @Test
    fun `blank null string and roots are hidden`() {
        for (bad in listOf("", "   ", "null", "/", "\\", "C:\\", "D:/")) {
            assertFalse("should hide: $bad", WorkspaceLabel.isShowable(bad))
            assertEquals("", WorkspaceLabel.shortName(bad))
        }
    }
}
