package com.voidai.link

import org.json.JSONArray
import org.json.JSONObject

/**
 * The secretary's reminders on this phone, by the contract of docs/secretary-devices.md: keeps the notices of the next
 * 48 h, and at each one's time asks the VOID who gives it. Without internet it rings by itself, notes that it did, and
 * says so later, in the order things happened. Nothing here touches Android (Reminders.kt does), so the tests run it whole.
 */
class Secretary(private val device: Device) {
    sealed interface Reply {
        data class Ok(val body: JSONObject) : Reply
        /** No internet, no answer in time, or the server is failing. */
        data object Silent : Reply
        /** Answered, and will not take this: asking again would not help. */
        data object Refused : Reply
        /** The phone was removed at the VOID. */
        data object Gone : Reply
    }

    /**
     * `items`: each key with its own words. `text`: the whole sentence. `older`: the earlier rings of the same important
     * reminder, whose notifications this one replaced; the answer is theirs too.
     */
    data class Card(val id: String, val items: List<Pair<String, String>>, val text: String, val quiet: Boolean, val older: List<String> = emptyList())

    interface Device {
        var saved: String?
        fun now(): Long
        fun post(payload: JSONObject): Reply
        /** Whether a notification can appear at all. */
        fun able(): Boolean
        /** So that a device in use goes first. */
        fun grace()
        /** Whether it really appeared. */
        fun show(card: Card): Boolean
        fun hide(id: String)
        /** The next alarm, in this phone's clock, or none. */
        fun arm(at: Long?)
        /** Sync when there is internet, and not before `delay`. */
        fun later(delay: Long)
    }

    data class Notice(val key: String, val text: String, val at: Long, val quiet: Boolean)
    private data class Said(val key: String, val at: Long, val answer: String?)

    /** Times are the server's: `offset` is its clock minus this phone's. */
    private inner class Kept(json: JSONObject) {
        var offset = json.optLong("offset")
        var syncedAt = json.optLong("syncedAt")
        var retryAt = json.optLong("retryAt")
        var misses = json.optInt("misses")
        var failures = json.optInt("failures")
        var notices = json.list("notices") { Notice(it.getString("key"), it.getString("text"), it.getLong("at"), it.optBoolean("quiet")) }
        var outbox = json.list("outbox") { Said(it.getString("key"), it.getLong("at"), it.optString("answer").ifEmpty { null }) }
        var cards = json.list("cards") { card ->
            Card(card.getString("id"), card.list("items") { it.getString("key") to it.getString("text") }, card.getString("text"), card.optBoolean("quiet"), card.strings("older"))
        }
        /** Given here, and when: a notice rings once on this phone, whatever the server still says. */
        val given = json.times("given")
        /** What the server called a notice this phone had to name by itself (see `snooze`). */
        val names = json.optJSONObject("names")?.let { names -> names.keys().asSequence().associateWith { names.getString(it) } }.orEmpty().toMutableMap()

        val now get() = device.now() + offset

        fun save() {
            val old = now - KEEP
            val live = notices.mapTo(mutableSetOf()) { it.key }.apply { outbox.forEach { add(it.key) } }
            given.entries.removeAll { (key, at) -> at < old && key !in live }
            names.keys.removeAll { local -> local !in given && notices.none { it.key == local } && outbox.none { it.key.startsWith(local) } }
            device.saved = JSONObject().put("offset", offset).put("syncedAt", syncedAt).put("retryAt", retryAt).put("misses", misses).put("failures", failures)
                .put("notices", JSONArray(notices.map { JSONObject().put("key", it.key).put("text", it.text).put("at", it.at).put("quiet", it.quiet) }))
                .put("outbox", JSONArray(outbox.map { JSONObject().put("key", it.key).put("at", it.at).put("answer", it.answer ?: "") }))
                .put("cards", JSONArray(cards.map { card -> JSONObject().put("id", card.id).put("text", card.text).put("quiet", card.quiet).put("older", JSONArray(card.older))
                    .put("items", JSONArray(card.items.map { (key, text) -> JSONObject().put("key", key).put("text", text) })) }))
                .put("given", JSONObject(given.toMap())).put("names", JSONObject(names.toMap())).toString()
        }

        fun due() = notices.filter { it.at <= now && it.key !in given }

        fun arm() {
            val coming = notices.filter { it.key !in given }
            if (coming.none { it.at <= now }) { misses = 0; retryAt = 0 }
            save()
            device.arm(coming.minOfOrNull { if (it.at > now) it.at else maxOf(now, retryAt) }?.minus(offset))
        }

        /** Someone else has it, or it could not be shown here: ask again after the other one's turn is over, then ever more seldom. */
        fun askLater() {
            retryAt = now + minOf(RETRY shl misses.coerceAtMost(7), HOUR)
            misses++
        }

        /** The VOID did not answer: again when there is internet, ever more seldom until it does. */
        fun later() {
            device.later(minOf(LATER shl failures.coerceAtMost(9), HOUR))
            failures++
        }

        fun gave(card: Card) {
            // Of each reminder only the last ring stays on the screen. The answer is also for the earlier rings of the same
            // time; another time is a thing of its own, and stays without an answer in the VOID's list.
            val reminders = card.items.mapTo(mutableSetOf()) { (key) -> reminder(key) }
            val times = card.items.mapTo(mutableSetOf()) { (key) -> occurrence(key) }
            val replaced = cards.filter { old -> old.id != card.id && old.items.all { (key) -> reminder(key) in reminders } }
            replaced.forEach { device.hide(it.id) }
            val older = replaced.flatMap { old -> old.older + old.items.map { it.first } }.filter { occurrence(it) in times }
            cards = (cards - replaced.toSet()).filter { it.id != card.id }.plus(card.copy(older = older)).takeLast(20)
            for ((key) in card.items) {
                given[key] = now
                // The same one under the name this phone gave it.
                notices.filter { it.key.endsWith("+") && it.at <= now && occurrence(it.key) == occurrence(key) }.forEach { given[it.key] = now }
            }
            misses = 0
            retryAt = 0
        }
    }

    private fun kept() = Kept(try { JSONObject(device.saved ?: "{}") } catch (_: Exception) { JSONObject() })

    /** How many are armed, when the next one is and when the list came, for the app's screen; in this phone's clock. */
    data class Summary(val count: Int, val next: Long?, val syncedAt: Long)
    fun summary(): Summary = kept().run {
        val coming = notices.filter { it.key !in given }
        Summary(coming.size, coming.minOfOrNull { it.at }?.minus(offset), syncedAt)
    }

    /** After a restart of the phone or an update of the app, both of which may drop the alarm. No network. */
    fun rearm() = synchronized(lock) { kept().arm() }

    /**
     * Says what happened here without internet, then brings the notices to come. `opened`: the user has just opened the
     * app, and what nobody could give is asked for at once, however long the wait had become.
     */
    fun sync(opened: Boolean = false) = synchronized(lock) {
        kept().run {
            if (opened) { retryAt = 0; misses = 0 }
            if (refresh(this) != Reply.Gone) arm()
        }
    }

    /** The alarm: gives what is due now, once, here or on another device. */
    fun ring(): Unit = synchronized(lock) {
        val kept = kept()
        if (kept.due().isEmpty()) return kept.arm()
        // It would hold for 45 s what another device can give.
        if (!device.able()) { kept.askLater(); return kept.arm() }
        device.grace()
        when (flush(kept)) {
            Reply.Gone -> return
            Reply.Silent -> { alone(kept); return kept.arm() }
            else -> {}
        }
        var more = true
        var turns = 0
        while (more && turns++ < TURNS) {
            val reply = device.post(JSONObject().put("op", "claim").put("can", JSONArray(listOf("speak", "notify"))))
            if (reply == Reply.Gone) return
            // Only a clear "null" keeps the phone quiet: a repeated reminder is better than a lost one.
            if (reply !is Reply.Ok || !reply.body.has("claim")) { alone(kept); return kept.arm() }
            val claim = reply.body.optJSONObject("claim")
            if (claim == null) { kept.askLater(); break }
            val keys = claim.strings("keys")
            val card = Card(keys.first(), keys.map { key -> key to (kept.notices.firstOrNull { it.key == key }?.text ?: claim.getString("text")) },
                claim.getString("text"), claim.optString("manner") == "notify")
            if (!device.show(card)) { kept.askLater(); break }
            kept.gave(card)
            kept.save()
            when (val start = device.post(JSONObject().put("op", "start").put("token", claim.getString("token")))) {
                is Reply.Ok -> if (start.body.has("speak") && start.body.isNull("speak")) withdraw(kept, card)
                Reply.Gone -> return
                else -> { told(kept, keys); break }
            }
            more = claim.optBoolean("more")
        }
        if (refresh(kept) != Reply.Gone) kept.arm()
    }

    /** "Feito", "Adiar 10 min" or "Dispensar". It counts from the touch, even if the VOID only hears of it later. */
    fun answer(id: String, answer: String) {
        // At once, even if a sync is still waiting for the network.
        device.hide(id)
        synchronized(lock) { answered(id, answer) }
    }

    private fun answered(id: String, answer: String) {
        val kept = kept()
        val card = kept.cards.firstOrNull { it.id == id } ?: return
        kept.cards -= card
        // The older first: at the VOID, each answer replaces what the one before it left to come.
        kept.outbox += card.older.map { Said(it, kept.now, answer) }
        for ((key, text) in card.items) {
            kept.outbox += Said(key, kept.now, answer)
            // The server makes the notice that comes back, but may not hear of it in time: until then, this phone's own.
            if (answer == SNOOZED) kept.notices += Notice("$key+", text, kept.now + SNOOZE, card.quiet)
        }
        kept.arm()
        if (refresh(kept) != Reply.Gone) kept.arm()
    }

    /** Without internet: every notice that is due, however late, with the words kept from the last sync. */
    private fun alone(kept: Kept) {
        // Of several times of the same reminder, only the last: the VOID skips the others too, so they are not told.
        val last = kept.due().groupBy { reminder(it.key) }.values.map { times ->
            times.maxBy { it.at }.also { last -> (times - last).forEach { kept.given[it.key] = kept.now } }
        }
        for (notice in last) {
            // As the server says it: one that was snoozed or insisted on was given before.
            val never = kept.now - notice.at > LATE && !notice.key.endsWith("+") && attempt(notice.key) == 0
            val card = Card(notice.key, listOf(notice.key to notice.text), "${if (never) "Não avisado na hora" else "Lembrete"}: ${notice.text.trimEnd('.')}.", notice.quiet)
            if (!device.show(card)) { kept.askLater(); break }
            kept.gave(card)
            told(kept, listOf(notice.key))
        }
        kept.later()
    }

    private fun told(kept: Kept, keys: List<String>) {
        kept.outbox += keys.map { Said(it, kept.now, null) }
        kept.save()
    }

    private fun withdraw(kept: Kept, card: Card) {
        device.hide(card.id)
        kept.cards = kept.cards.filter { it.id != card.id }
    }

    private fun refresh(kept: Kept): Reply {
        val sent = flush(kept)
        val reply = if (sent is Reply.Ok) fetch(kept) else sent
        if (reply == Reply.Silent) kept.later()
        if (reply !is Reply.Ok) { kept.save(); return reply }
        kept.failures = 0
        // What this phone named by itself is now in the server's list, under its real name.
        kept.notices = kept.notices.filter { !it.key.endsWith("+") }
        val open = reply.body.strings("open").toSet()
        kept.cards.filter { card -> card.items.none { (key) -> (kept.names[key] ?: key) in open } }.forEach { withdraw(kept, it) }
        return reply
    }

    private fun fetch(kept: Kept): Reply {
        val asked = device.now()
        val reply = device.post(JSONObject().put("op", "sync"))
        if (reply !is Reply.Ok) return reply
        val body = reply.body
        val list = body.optJSONArray("notices") ?: return Reply.Refused
        kept.offset = body.getLong("now") - (asked + device.now()) / 2
        kept.syncedAt = device.now()
        // A preview gives nothing.
        val coming = if (body.optBoolean("enabled")) list.objects { Notice(it.getString("key"), it.getString("text"), it.getLong("at"), it.optString("manner") == "notify") } else emptyList()
        kept.notices = kept.notices.filter { it.key.endsWith("+") } + coming
        return reply
    }

    /** One at a time, oldest first; each leaves the list only when the server has it. */
    private fun flush(kept: Kept): Reply {
        while (kept.outbox.isNotEmpty()) {
            val said = kept.outbox.first()
            val found = named(kept, said.key)
            if (found is Reply && found !is Reply.Ok && found != Reply.Refused) return found
            val key = kept.names[said.key] ?: said.key
            if (!key.endsWith("+")) {
                val payload = if (said.answer == null) JSONObject().put("op", "told").put("keys", JSONArray(listOf(key)))
                    else JSONObject().put("op", "answer").put("key", key).put("answer", said.answer)
                val reply = device.post(payload.put("at", said.at))
                if (reply == Reply.Silent || reply == Reply.Gone) return reply
            }
            kept.outbox = kept.outbox.drop(1)
            kept.save()
        }
        return Reply.Ok(JSONObject())
    }

    /**
     * "Adiar" without internet makes a notice of this phone's own, "<key>+". If it already rang, the server has to know
     * which of its own that was: the newest of the same reminder and occurrence.
     */
    private fun named(kept: Kept, key: String): Reply? {
        if (!key.endsWith("+") || key in kept.names) return null
        val before = key.dropLast(1).let { kept.names[it] ?: it }
        if (before.endsWith("+")) return null
        val reply = fetch(kept)
        if (reply is Reply.Ok) {
            kept.notices.filter { occurrence(it.key) == occurrence(before) && !it.key.endsWith("+") && attempt(it.key) > attempt(before) }.maxByOrNull { attempt(it.key) }?.let {
                kept.names[key] = it.key
                kept.given[key]?.let { at -> kept.given[it.key] = at }
            }
        }
        return reply
    }

    private fun reminder(key: String) = key.split(':').getOrElse(1) { key }
    /** lembrete:<id>:<occurrence>, without the attempt. */
    private fun occurrence(key: String) = key.substringBeforeLast(':')
    private fun attempt(key: String) = key.substringAfterLast(':').toIntOrNull() ?: 0

    companion object {
        /** One at a time in the whole app: the alarm, the signal, the buttons and the screen. */
        private val lock = Any()
        const val DONE = "done"
        const val SNOOZED = "snoozed"
        const val IGNORED = "ignored"
        const val SNOOZE = 10 * 60_000L
        /** After another device's turn, which lasts 45 s. */
        const val RETRY = 50_000L
        const val LATER = 10_000L
        /** Later than this, the notice says so. */
        const val LATE = 2 * 60_000L
        const val HOUR = 3_600_000L
        const val DAY = 24 * HOUR
        private const val KEEP = 4 * DAY
        private const val TURNS = 5
    }
}

private fun <T> JSONArray.objects(read: (JSONObject) -> T): List<T> = (0 until length()).mapNotNull { index -> try { read(getJSONObject(index)) } catch (_: Exception) { null } }
private fun <T> JSONObject.list(name: String, read: (JSONObject) -> T): List<T> = optJSONArray(name)?.objects(read).orEmpty()
private fun JSONObject.strings(name: String): List<String> = optJSONArray(name)?.let { array -> (0 until array.length()).map(array::getString) }.orEmpty()
private fun JSONObject.times(name: String): MutableMap<String, Long> =
    optJSONObject(name)?.let { times -> times.keys().asSequence().associateWith { times.getLong(it) } }.orEmpty().toMutableMap()
