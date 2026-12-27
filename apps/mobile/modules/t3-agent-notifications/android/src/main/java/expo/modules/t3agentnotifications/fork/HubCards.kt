package expo.modules.t3agentnotifications.fork

private const val MAX_ROWS = 5

// Adapted from danielphan/t3code (MIT). See packages/fork-hub-transport/NOTICE.md.

private fun phaseOrder(phase: String?) = when (phase) {
  "waiting_for_approval", "waiting_for_input" -> 0
  "failed" -> 1
  "starting", "running" -> 2
  else -> 3
}

/** The status is the first of the three parts of a line. */
private fun lineOrder(line: String) = when (line.substringBefore('\t')) {
  "Approval", "Input" -> 0
  "Failed" -> 1
  "Done" -> 3
  else -> 2
}

/** Makes one card from the live card of each PC. One card stays as it is. */
internal fun mergeCards(cards: Collection<Map<String, String>>): Map<String, String> =
  when (cards.size) {
    0 -> mapOf("active" to "false", "activity_expires_at" to "0")
    1 -> cards.single().filterKeys { it == "active" || it.startsWith("activity_") }
    else -> mergeSeveral(cards)
  }

private fun titleOf(active: Int, attention: Int, failed: Boolean): String {
  val needs = "$attention need${if (attention == 1) "s" else ""} attention"
  return when {
    active > 0 && attention > 0 -> "${titleOf(active, 0, failed)} \u00b7 $needs"
    active > 0 -> "$active active agent${if (active == 1) "" else "s"}"
    failed -> "Agent work failed"
    else -> "Agent work completed"
  }
}

private fun mergeSeveral(cards: Collection<Map<String, String>>): Map<String, String> {
  fun sum(key: String) = cards.sumOf { it[key]?.toIntOrNull() ?: 0 }
  val sorted = cards.sortedBy { phaseOrder(it["activity_phase"]) }
  val hero = sorted.first()
  val active = sum("activity_active_count")
  val attention = sum("activity_attention_count")
  val lines = sorted
    .flatMap { card -> (0 until MAX_ROWS).mapNotNull { card["activity_line_$it"] } }
    .sortedBy(::lineOrder)
    .take(MAX_ROWS)
  val chip = if (attention > 0) "Review" else "Active"
  val failed = cards.any { it["activity_phase"] == "failed" }
  return mapOf(
    "active" to "${active > 0}",
    "activity_chip" to if (active > 0) chip else "",
    "activity_title" to titleOf(active, attention, failed),
    "activity_phase" to hero["activity_phase"].orEmpty(),
    "activity_active_count" to "$active",
    "activity_attention_count" to "$attention",
    "activity_body" to hero["activity_body"].orEmpty(),
    "activity_path" to (hero["activity_path"] ?: "/"),
    "activity_expires_at" to "${cards.maxOf { it["activity_expires_at"]?.toLongOrNull() ?: 0 }}"
  ) + lines.withIndex().associate { (index, line) -> "activity_line_$index" to line }
}
