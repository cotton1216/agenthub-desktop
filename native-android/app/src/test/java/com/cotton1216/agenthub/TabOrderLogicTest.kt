package com.cotton1216.agenthub

import com.cotton1216.agenthub.ui.TabSwipeLogic
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TabOrderLogicTest {
    @Test fun defaultOrderIsSixLogicalIndices() {
        assertEquals(listOf(0, 1, 2, 3, 4, 5), TabSwipeLogic.sanitizeTabOrder(null))
        assertEquals(6, TabSwipeLogic.sanitizeTabOrder("").size)
    }

    @Test fun customOrderKeepsValidPermutationAndDropsDuplicatesOrOutOfRange() {
        assertEquals(listOf(4, 0, 2, 1, 3, 5), TabSwipeLogic.sanitizeTabOrder("4,0,2,99,-1,4,0,2,1,3,5"))
        assertEquals(listOf(5, 0, 1, 2, 3, 4), TabSwipeLogic.sanitizeTabOrder("5"))
        assertEquals(listOf(0, 1, 2, 3, 4, 5), TabSwipeLogic.sanitizeTabOrder("abc,,"))
    }

    @Test fun moveInOrderSwapsSlotsCorrectly() {
        val order = TabSwipeLogic.sanitizeTabOrder(null).toMutableList()
        assertTrue(TabSwipeLogic.moveInOrder(order, 4, 0))
        assertEquals(listOf(4, 0, 1, 2, 3, 5), order)
        assertTrue(TabSwipeLogic.moveInOrder(order, 0, 5))
        assertEquals(listOf(0, 1, 2, 3, 5, 4), order)
        assertFalse(TabSwipeLogic.moveInOrder(order, 0, 0))
        assertFalse(TabSwipeLogic.moveInOrder(order, -1, 2))
    }
}
