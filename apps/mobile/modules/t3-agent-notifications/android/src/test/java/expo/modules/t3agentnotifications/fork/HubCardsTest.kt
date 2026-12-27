package expo.modules.t3agentnotifications.fork

import org.junit.Assert.assertEquals
import org.junit.Test

class HubCardsTest {
  private fun card(
    source: String,
    phase: String,
    active: Int,
    attention: Int,
    vararg lines: String
  ) =
    mapOf(
      "active" to "${active > 0}",
      "activity_phase" to phase,
      "activity_active_count" to "$active",
      "activity_attention_count" to "$attention",
      "activity_body" to lines.first(),
      "activity_path" to "/threads/$source/thread",
      "activity_expires_at" to "${source.length * 1000}"
    ) + lines.withIndex().associate { (index, line) -> "activity_line_$index" to line }

  private fun lines(card: Map<String, String>) = (0..5).mapNotNull { card["activity_line_$it"] }

  @Test
  fun oneCardStaysAsItIs() {
    val only = card("a", "running", 1, 0, "Working\tA\tP")
    assertEquals(only, mergeCards(listOf(only + ("source" to "a"))))
  }

  @Test
  fun aWaitingPcComesFirst() {
    val merged = mergeCards(
      listOf(
        card("a", "running", 1, 0, "Working\tA\tP"),
        card("bb", "waiting_for_approval", 1, 1, "Approval\tB\tQ")
      )
    )
    assertEquals("true", merged["active"])
    assertEquals("Review", merged["activity_chip"])
    assertEquals("2 active agents \u00b7 1 needs attention", merged["activity_title"])
    assertEquals("waiting_for_approval", merged["activity_phase"])
    assertEquals("/threads/bb/thread", merged["activity_path"])
    assertEquals("2000", merged["activity_expires_at"])
    assertEquals(listOf("Approval\tB\tQ", "Working\tA\tP"), lines(merged))
  }

  @Test
  fun fiveRowsStayWithTheUrgentOnesOfEachPcFirst() {
    val merged = mergeCards(
      listOf(
        card(
          "a",
          "waiting_for_input",
          4,
          1,
          "Input\t1\tP",
          "Working\t2\tP",
          "Working\t3\tP",
          "Done\t4\tP"
        ),
        card(
          "b",
          "waiting_for_approval",
          2,
          1,
          "Approval\t5\tQ",
          "Failed\t6\tQ",
          "Connecting\t7\tQ"
        )
      )
    )
    assertEquals(
      listOf("Input\t1\tP", "Approval\t5\tQ", "Failed\t6\tQ", "Working\t2\tP", "Working\t3\tP"),
      lines(merged)
    )
  }

  @Test
  fun finishedWorkOfTwoPcsIsNotActive() {
    val done = card("a", "completed", 0, 0, "Done\tA\tP")
    val failed = card("b", "failed", 0, 0, "Failed\tB\tQ")
    assertEquals("Agent work completed", mergeCards(listOf(done, done))["activity_title"])
    val merged = mergeCards(listOf(done, failed))
    assertEquals("false" to "", merged["active"] to merged["activity_chip"])
    assertEquals(
      "Agent work failed" to "failed",
      merged["activity_title"] to merged["activity_phase"]
    )
  }

  @Test
  fun noCardEndsTheCardOnTheScreen() = assertEquals("false", mergeCards(emptyList())["active"])
}
