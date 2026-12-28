package org.spirit.lan

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import java.net.Inet4Address
import java.net.Inet6Address

/** One browser per application. Only advertise actually bound TCP listeners.
 * All state changes, including callbacks arriving after stop, run on main. */
internal class SpiritLan(context: Context, private val onHint: (String) -> Unit) {
    private val manager = context.applicationContext.getSystemService(NsdManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var current = emptyMap<String, Int>()
    private var session: Session? = null

    fun update(listeners: Map<String, Int>) {
        main.post {
            if (listeners == current && session != null) return@post
            session?.close()
            session = null
            current = listeners
            if (current.isNotEmpty() && manager != null) {
                val next = Session()
                session = next
                next.open()
            }
        }
    }

    private inner class Session : NsdManager.DiscoveryListener {
        private val registrations = mutableListOf<NsdManager.RegistrationListener>()
        private val pending = linkedMapOf<String, NsdServiceInfo>()
        private var resolving = false
        private val restart = Runnable {
            if (session === this) {
                close()
                session = null
                if (current.isNotEmpty()) {
                    val next = Session()
                    session = next
                    next.open()
                }
            }
        }

        fun open() {
            for ((peer, port) in current) {
                val listener = object : NsdManager.RegistrationListener {
                    override fun onRegistrationFailed(info: NsdServiceInfo, code: Int) = Unit
                    override fun onUnregistrationFailed(info: NsdServiceInfo, code: Int) = Unit
                    override fun onServiceRegistered(info: NsdServiceInfo) = Unit
                    override fun onServiceUnregistered(info: NsdServiceInfo) = Unit
                }
                val record = NsdServiceInfo().apply {
                    serviceName = "s1-$peer"
                    serviceType = TYPE
                    this.port = port
                }
                runCatching { manager.registerService(record, NsdManager.PROTOCOL_DNS_SD, listener) }
                    .onSuccess { registrations.add(listener) }
            }
            runCatching { manager.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, this) }
            // Refresh expired hints, recover after multicast suppression or link changes.
            main.postDelayed(restart, 75_000)
        }

        fun close() {
            main.removeCallbacks(restart)
            runCatching { manager.stopServiceDiscovery(this) }
            registrations.forEach { runCatching { manager.unregisterService(it) } }
            pending.clear()
        }

        override fun onServiceFound(info: NsdServiceInfo) {
            main.post {
                if (session !== this || pending.size >= 16) return@post
                val name = info.serviceName ?: return@post
                if (!NAME.matches(name) || name.drop(3) in current) return@post
                pending[name] = info
                resolveNext()
            }
        }
        override fun onServiceLost(info: NsdServiceInfo) {
            main.post { pending.remove(info.serviceName) }
        }

        // Old Android versions allow only one simultaneous resolve per app.
        @Suppress("DEPRECATION")
        private fun resolveNext() {
            if (session !== this || resolving) return
            val name = pending.keys.firstOrNull() ?: return
            val request = pending.remove(name) ?: return
            resolving = true
            val done = { result: NsdServiceInfo? ->
                main.post {
                    if (session !== this) return@post
                    resolving = false
                    if (result != null && result.serviceName == name && result.port in 1024..65535) {
                        val host = result.host
                        val ip = host?.hostAddress
                        val family = when (host) {
                            is Inet4Address -> "ip4"
                            is Inet6Address -> "ip6"
                            else -> null
                        }
                        if (family != null && ip != null && '%' !in ip) {
                            onHint("/$family/$ip/tcp/${result.port}/p2p/${name.drop(3)}")
                        }
                    }
                    main.postDelayed({ resolveNext() }, 500)
                }
            }
            runCatching {
                manager.resolveService(request, object : NsdManager.ResolveListener {
                    override fun onServiceResolved(info: NsdServiceInfo) { done(info) }
                    override fun onResolveFailed(info: NsdServiceInfo, error: Int) { done(null) }
                })
            }.onFailure { done(null) }
        }

        override fun onDiscoveryStarted(type: String) = Unit
        override fun onDiscoveryStopped(type: String) = Unit
        override fun onStartDiscoveryFailed(type: String, code: Int) = Unit
        override fun onStopDiscoveryFailed(type: String, code: Int) = Unit
    }

    companion object {
        private const val TYPE = "_spirit-v1._tcp."
        private val NAME = Regex("s1-12D3Koo[1-9A-HJ-NP-Za-km-z]{45}")
        private val TCP = Regex("/ip[46]/([^/]+)/tcp/([0-9]+)")
        fun port(addresses: Collection<String>): Int? = addresses.mapNotNull { address ->
            val match = TCP.matchEntire(address) ?: return@mapNotNull null
            if (match.groupValues[1] in listOf("127.0.0.1", "::1")) return@mapNotNull null
            match.groupValues[2].toIntOrNull()?.takeIf { it in 1024..65535 }
        }.firstOrNull()
    }
}
