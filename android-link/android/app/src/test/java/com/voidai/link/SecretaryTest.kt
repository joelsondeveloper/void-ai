package com.voidai.link

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The phone's half of docs/secretary-devices.md, against a small server that keeps its rules. No Android, no network. */
class SecretaryTest {
    private val minute = 60_000L
    private val start = 1_800_000_000_000L
    /** The server's clock is 90 s ahead of the phone's. */
    private val ahead = 90_000L

    private inner class Delivery(val key: String, val text: String, var at: Long, val manner: String = "speak", var status: String = "pending", var answer: String? = null)

    private inner class World : Secretary.Device {
        var clock = start
        val time get() = clock + ahead
        val list = mutableListOf<Delivery>()
        val asked = mutableListOf<String>()
        val rang = mutableListOf<Secretary.Card>()
        val shown = mutableSetOf<String>()
        var online = true
        var enabled = true
        /** Fails, or loses the answer of, one kind of request. */
        var fails: String? = null
        var loses: String? = null
        var says: Secretary.Reply? = null
        var appears = true
        var armed: Long? = null
        var laters = 0
        var beforeStart: () -> Unit = {}
        override var saved: String? = null
        val phone get() = Secretary(this)

        fun remind(id: Int, text: String, at: Long, attempt: Int = 0, manner: String = "speak") =
            Delivery("lembrete:0000000$id-0000-0000-0000-000000000000:$at:$attempt", text, at, manner).also(list::add)

        override fun now() = clock
        override fun grace() {}
        override fun show(card: Secretary.Card): Boolean { if (appears) { rang += card; shown += card.id }; return appears }
        override fun hide(id: String) { shown -= id }
        override fun arm(at: Long?) { armed = at }
        override fun later() { laters++ }

        override fun post(payload: JSONObject): Secretary.Reply {
            val op = payload.getString("op")
            if (!online || fails == op) return Secretary.Reply.Silent
            says?.let { return it }
            asked += op
            val reply = JSONObject(serve(op, payload).toString())
            return if (loses == op) Secretary.Reply.Silent else Secretary.Reply.Ok(reply)
        }

        private fun serve(op: String, data: JSONObject): JSONObject = when (op) {
            "sync" -> JSONObject().put("enabled", enabled).put("now", time).put("revision", 1)
                .put("open", JSONArray(list.filter { it.status == "spoken" }.map { it.key }))
                .put("notices", JSONArray(list.filter { it.status == "pending" || it.status == "claimed" }.map {
                    JSONObject().put("key", it.key).put("text", it.text).put("at", it.at).put("manner", it.manner).put("important", false) }))
            "claim" -> {
                val due = list.filter { it.status == "pending" && it.at <= time }
                val mine = due.filter { it.manner == due.first().manner }
                mine.forEach { it.status = "claimed" }
                JSONObject().put("claim", if (mine.isEmpty()) JSONObject.NULL else JSONObject().put("token", "t").put("manner", mine.first().manner)
                    .put("text", mine.joinToString("; ") { it.text }).put("keys", JSONArray(mine.map { it.key })).put("more", mine.size < due.size).put("leaseMs", 45_000))
            }
            "start" -> {
                beforeStart()
                val mine = list.filter { it.status == "claimed" }
                mine.forEach { it.status = "spoken" }
                JSONObject().put("speak", if (mine.isEmpty()) JSONObject.NULL else JSONObject().put("keys", JSONArray(mine.map { it.key })))
            }
            "told" -> {
                val keys = data.getJSONArray("keys").let { keys -> (0 until keys.length()).map(keys::getString) }
                assertTrue(data.getLong("at") <= time)
                keys.forEach { key -> assertFalse(key, key.endsWith("+")) }
                list.filter { it.key in keys && it.status in listOf("pending", "claimed") && it.at <= time + minute }.forEach { it.status = "spoken" }
                JSONObject().put("ok", true)
            }
            "answer" -> {
                val item = list.firstOrNull { it.key == data.getString("key") && it.status == "spoken" }
                item?.status = "answered"
                item?.answer = data.getString("answer")
                if (item != null && item.answer == "snoozed") {
                    val (prefix, attempt) = item.key.substringBeforeLast(':') to item.key.substringAfterLast(':').toInt()
                    list += Delivery("$prefix:${attempt + 1}", item.text, maxOf(time, data.getLong("at") + 10 * minute), item.manner)
                }
                JSONObject().put("ok", item != null)
            }
            else -> error(op)
        }

        /** Lets the time pass as the phone would: the alarm goes off whenever it is due. */
        fun until(at: Long) {
            var turns = 0
            while (true) {
                val next = armed ?: break
                if (next > at) break
                check(turns++ < 40) { "the alarm never rests" }
                clock = maxOf(clock, next)
                armed = null
                phone.ring()
            }
            clock = at
        }
    }

    @Test fun aReminderRingsOnTimeOnceWithTheServersClock() {
        val world = World()
        world.remind(1, "tomar o remédio", start + ahead + 5 * minute)
        world.phone.sync()
        assertEquals("the alarm is in the phone's clock", start + 5 * minute, world.armed)
        assertEquals(Secretary.Summary(1, start + 5 * minute, start), world.phone.summary())
        world.asked.clear()
        world.until(start + 60 * minute)
        assertEquals(listOf("claim", "start", "sync"), world.asked)
        assertEquals(listOf("tomar o remédio"), world.rang.map { it.text })
        assertEquals("spoken", world.list.single().status)
        assertNull(world.armed)
    }

    @Test fun doneIsSentAndTheNotificationLeaves() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute)
        world.phone.sync()
        world.until(start + 2 * minute)
        world.phone.answer(world.rang.single().id, Secretary.DONE)
        assertEquals("done", world.list.single().answer)
        assertTrue(world.shown.isEmpty())
    }

    @Test fun whatAnotherDeviceTookOrWasCancelledNeverAppears() {
        val world = World()
        val taken = world.remind(1, "sair", start + ahead + minute)
        val cancelled = world.remind(2, "voltar", start + ahead + 2 * minute)
        world.phone.sync()
        taken.status = "spoken"; cancelled.status = "cancelled"
        world.until(start + 60 * minute)
        assertTrue(world.rang.isEmpty())
        assertNull(world.armed)
    }

    @Test fun aDeviceThatTookItAndWentAwayLeavesItToThePhone() {
        val world = World()
        val item = world.remind(1, "sair", start + ahead + minute)
        world.phone.sync()
        item.status = "claimed"
        world.until(start + minute + 10_000)
        assertTrue(world.rang.isEmpty())
        assertEquals(start + minute + 50_000, world.armed)
        item.status = "pending"
        world.until(start + 5 * minute)
        assertEquals(1, world.rang.size)
    }

    @Test fun whileNobodyAnswersThePhoneAsksEverMoreSeldom() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute).status = "claimed"
        world.phone.sync()
        world.asked.clear()
        world.until(start + 6 * 60 * minute)
        assertTrue("${world.asked.count { it == "claim" }}", world.asked.count { it == "claim" } in 5..14)
    }

    @Test fun withoutInternetItRingsByItselfAndLaterSaysSoInOrder() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute)
        world.remind(2, "beber água", start + ahead + 2 * minute, manner = "notify")
        world.phone.sync()
        world.online = false
        world.until(start + 3 * minute)
        assertEquals(listOf("Lembrete: sair." to false, "Lembrete: beber água." to true), world.rang.map { it.text to it.quiet })
        world.phone.answer(world.rang.first().id, Secretary.DONE)
        assertTrue(world.laters > 0)
        assertNull("nothing rings again", world.armed)
        world.online = true
        world.asked.clear()
        world.phone.sync()
        assertEquals(listOf("told", "told", "answer", "sync"), world.asked)
        assertEquals(listOf("answered", "spoken"), world.list.map { it.status })
        world.until(start + 60 * minute)
        assertEquals(2, world.rang.size)
    }

    @Test fun anAnswerToTheClaimThatIsLostRingsHereAndCountsOnce() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute)
        world.phone.sync()
        world.loses = "claim"
        world.until(start + 2 * minute)
        assertEquals(1, world.rang.size)
        world.loses = null
        world.phone.sync()
        assertEquals("spoken", world.list.single().status)
        world.until(start + 60 * minute)
        assertEquals(1, world.rang.size)
    }

    @Test fun aStartThatDoesNotArriveIsToldLater() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute)
        world.phone.sync()
        world.fails = "start"
        world.until(start + 2 * minute)
        assertEquals("spoken", world.list.single().status)
        assertEquals(1, world.rang.size)
    }

    @Test fun aStartThatIsRefusedTakesTheNotificationBack() {
        val world = World()
        val item = world.remind(1, "sair", start + ahead + minute)
        world.phone.sync()
        world.beforeStart = { item.status = "cancelled" }
        world.until(start + 2 * minute)
        assertTrue(world.shown.isEmpty())
    }

    @Test fun aNotificationThatDoesNotAppearIsNotCountedAsGiven() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute)
        world.phone.sync()
        world.appears = false
        world.asked.clear()
        world.until(start + minute)
        assertFalse("start" in world.asked)
        assertEquals("claimed", world.list.single().status)
        assertTrue(world.armed!! >= start + minute + 50_000)
    }

    @Test fun snoozedOnlineComesBackOnceInTenMinutes() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute)
        world.phone.sync()
        world.until(start + 2 * minute)
        world.phone.answer(world.rang.single().id, Secretary.SNOOZED)
        assertEquals(start + 12 * minute, world.armed)
        world.until(start + 60 * minute)
        assertEquals(2, world.rang.size)
        assertEquals(listOf("answered", "spoken"), world.list.map { it.status })
    }

    @Test fun snoozedWithoutInternetComesBackByItselfAndNotAgainWhenTheInternetDoes() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute)
        world.phone.sync()
        world.online = false
        world.until(start + 2 * minute)
        world.phone.answer(world.rang.last().id, Secretary.SNOOZED)
        world.until(start + 13 * minute)
        assertEquals(2, world.rang.size)
        world.phone.answer(world.rang.last().id, Secretary.SNOOZED)
        world.until(start + 30 * minute)
        assertEquals(listOf("Lembrete: sair.", "Lembrete: sair.", "Lembrete: sair."), world.rang.map { it.text })
        world.phone.answer(world.rang.last().id, Secretary.DONE)
        world.online = true
        world.phone.sync()
        assertEquals(listOf("snoozed", "snoozed", "done"), world.list.map { it.answer })
        world.until(start + 120 * minute)
        assertEquals(3, world.rang.size)
        assertNull(world.armed)
    }

    @Test fun snoozedWithoutInternetThatIsBackBeforeTheTimeRingsOnce() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute)
        world.phone.sync()
        world.online = false
        world.until(start + 2 * minute)
        world.phone.answer(world.rang.last().id, Secretary.SNOOZED)
        world.online = true
        // No sync in between: the alarm itself finds the internet back.
        world.until(start + 60 * minute)
        assertEquals(2, world.rang.size)
        assertEquals(listOf("answered", "spoken"), world.list.map { it.status })
        // And with the last sync failing, the one just given does not ring under its other name.
        val other = World()
        other.remind(1, "sair", start + ahead + minute)
        other.phone.sync()
        other.online = false
        other.until(start + 2 * minute)
        other.phone.answer(other.rang.last().id, Secretary.SNOOZED)
        other.online = true
        other.fails = "sync"
        other.until(start + 60 * minute)
        assertEquals(2, other.rang.size)
    }

    @Test fun answeredOnAnotherDeviceTheNotificationLeavesHere() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute)
        world.phone.sync()
        world.until(start + 2 * minute)
        assertEquals(1, world.shown.size)
        world.list.single().status = "answered"
        world.phone.sync()
        assertTrue(world.shown.isEmpty())
    }

    @Test fun workAndRestTogetherAreTwoNotifications() {
        val world = World()
        world.remind(1, "sair", start + ahead + minute)
        world.remind(2, "beber água", start + ahead + minute, manner = "notify")
        world.phone.sync()
        world.until(start + 2 * minute)
        assertEquals(listOf(false, true), world.rang.map { it.quiet })
    }

    @Test fun theLateOnesRingWhenThePhoneIsBackHoweverLateAndSaySo() {
        val world = World()
        world.remind(1, "pagar", start + ahead + minute)
        world.remind(2, "sair", start + ahead + 32 * 60 * minute)
        world.phone.sync()
        world.online = false
        world.clock = start + 32 * 60 * minute
        world.phone.rearm()
        world.until(world.clock)
        assertEquals(listOf("Não avisado na hora: pagar.", "Lembrete: sair."), world.rang.map { it.text })
    }

    @Test fun aRemovedPhoneStaysSilentAPreviewArmsNothingAndAnOlderServerIsNotAskedAgain() {
        val removed = World()
        removed.remind(1, "sair", start + ahead + minute)
        removed.phone.sync()
        removed.says = Secretary.Reply.Gone
        removed.until(start + 2 * minute)
        assertTrue(removed.rang.isEmpty())
        val preview = World().apply { enabled = false }
        preview.remind(1, "sair", start + ahead + minute)
        preview.phone.sync()
        assertNull(preview.armed)
        val older = World().apply { says = Secretary.Reply.Refused }
        older.phone.sync()
        assertEquals(0, older.laters)
    }
}
