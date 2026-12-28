// Run on the host JVM with UniFFI Kotlin bindings, coroutines, JNA and
// the matching native library. No Android framework or public seed needed.
import java.io.File
import kotlinx.coroutines.*
import uniffi.spiritchat_crypto_core_ffi.*
import uniffi.spiritchat_crypto_core_ffi.FfiP2pEvent as Event

private suspend fun FfiP2pNode.listen(): String {
    while (true) {
        val event = nextEvent() ?: error("operator closed")
        if (event is Event.ListeningOn && event.address.startsWith("/ip4/127.0.0.1/tcp/"))
            return event.address + "/p2p/" + localPeerId()
    }
}

private suspend fun FfiP2pNode.stopAndDrain() {
    shutdown()
    while (nextEvent() != null) { }
    close()
}

fun main() = runBlocking {
    val dir = kotlin.io.path.createTempDirectory("spirit-node-").toFile()
    try {
        withTimeout(45_000) {
            val operator = FfiP2pNode.spawnOperator(FfiIdentity.generate().secretBytes(),
                File(dir, "operator").apply { mkdirs() }.resolve("ledger.redb").absolutePath, 0u, emptyList(), false)
            try {
                val address = operator.listen()
                val seed = FfiIdentity.generate().secretBytes()
                val db = File(dir, "client").apply { mkdirs() }.resolve("ledger.redb").absolutePath
                repeat(2) { round ->
                    val client = FfiP2pNode.spawn(seed, db)
                    try {
                        check(client.volunteerStatus().requested == (round == 1))
                        if (round == 0) {
                            client.setVolunteerRelay(true)

                            check(client.bootstrapPeers().isEmpty())
                            check(client.setPublicDirectory("# no operators yet") == 0u)
                            check(runCatching { client.setPublicDirectory(address) }.isFailure)
                            check(runCatching { client.observeLanPeer(address) }.isFailure)
                            check(client.bootstrapPeers().isEmpty())
                            client.setBootstrapPeers(listOf(address))
                            check(runCatching { client.setBootstrapPeers(listOf("invalid")) }.isFailure)
                        }
                        withTimeout(3_000) {
                            while (!client.volunteerStatus().enabled) delay(20)
                        }
                        check(client.bootstrapPeers() == listOf(address))
                        while (true) {
                            val e = client.nextEvent() ?: error("client closed")
                            if (e is Event.PeerIdentified && e.peerId == operator.localPeerId()) break
                        }
                        if (round == 1) {
                            client.setBootstrapPeers(emptyList())
                            client.setVolunteerRelay(false)
                            withTimeout(3_000) {
                                while (client.volunteerStatus().enabled) delay(20)
                            }
                            check(!client.volunteerStatus().requested)
                            println("Volunteer consent persisted, own client reconnected, consent revoked")
                        }
                    } finally {
                        client.stopAndDrain()
                    }
                }
                println("Operator and mobile FFI passed live bootstrap, invalid input, reconnect and removal")
            } finally {
                operator.stopAndDrain()
            }
        }
    } finally {
        dir.deleteRecursively()
    }
}
