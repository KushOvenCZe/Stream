package cz.kushoven.stream

import android.util.Log
import org.java_websocket.WebSocket
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.server.WebSocketServer
import java.net.InetSocketAddress
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Rychlý místní kanál (jen 127.0.0.1) mezi aplikací a vysílačem ve WebView.
 * Posílá binární zprávy: 1. bajt = typ (1 = JPEG snímek, 2 = PCM zvuk), zbytek = data.
 */
object MediaSocket {
    private const val TAG = "MediaSocket"
    const val TYPE_VIDEO: Byte = 1
    const val TYPE_AUDIO: Byte = 2
    const val TYPE_H264: Byte = 3
    const val TYPE_CONFIG: Byte = 4

    val token: String = ByteArray(12).also { SecureRandom().nextBytes(it) }
        .joinToString("") { "%02x".format(it) }

    @Volatile var port: Int = 0
        private set

    private var server: Server? = null
    @Volatile private var client: WebSocket? = null

    // Zpětný tlak: další snímek pošleme, až WebView potvrdí předchozí.
    private val framePending = AtomicBoolean(false)
    @Volatile private var framePendingSince = 0L

    @Synchronized
    fun start() {
        if (server != null) return
        for (p in 47321..47340) {
            try {
                // Ověří, že je port volný (WebSocketServer chybu hlásí až později).
                java.net.ServerSocket(p, 1, java.net.InetAddress.getByName("127.0.0.1")).close()
                val s = Server(p)
                s.isReuseAddr = true
                s.connectionLostTimeout = 0
                s.start()
                server = s
                port = p
                Log.i(TAG, "listening on $p")
                return
            } catch (e: Exception) {
                Log.w(TAG, "port $p failed", e)
            }
        }
    }

    fun hasClient(): Boolean = client?.isOpen == true

    fun sendVideo(jpeg: ByteArray, now: Long) {
        val c = client ?: return
        if (!c.isOpen) return
        if (framePending.get() && now - framePendingSince < 500) return
        framePending.set(true)
        framePendingSince = now
        send(c, TYPE_VIDEO, jpeg, jpeg.size)
    }

    fun sendAudio(pcm: ByteArray, length: Int) {
        val c = client ?: return
        if (!c.isOpen) return
        send(c, TYPE_AUDIO, pcm, length)
    }

    /** H.264 snímek: [3][1 = klíčový][8 B čas v µs][data]. Nic se nezahazuje. */
    fun sendH264(data: ByteArray, key: Boolean, ptsUs: Long) {
        val c = client ?: return
        if (!c.isOpen) return
        try {
            val buf = ByteBuffer.allocate(data.size + 10)
            buf.put(TYPE_H264)
            buf.put(if (key) 1 else 0)
            buf.putLong(ptsUs)
            buf.put(data)
            buf.flip()
            c.send(buf)
        } catch (e: Exception) {
            Log.w(TAG, "send failed", e)
        }
    }

    /** Nový enkodér (start/otočení): [4][šířka 2 B][výška 2 B][kodek: 1 = H.264, 2 = VP8]. */
    @Volatile private var lastConfig: ByteArray? = null
    fun sendConfig(w: Int, h: Int, codec: Int) {
        val msg = ByteBuffer.allocate(6).put(TYPE_CONFIG).putShort(w.toShort()).putShort(h.toShort()).put(codec.toByte()).array()
        lastConfig = msg
        val c = client ?: return
        try { if (c.isOpen) c.send(msg) } catch (_: Exception) {}
    }

    fun resetPending() = framePending.set(false)

    private fun send(c: WebSocket, type: Byte, data: ByteArray, length: Int) {
        try {
            val buf = ByteBuffer.allocate(length + 1)
            buf.put(type)
            buf.put(data, 0, length)
            buf.flip()
            c.send(buf)
        } catch (e: Exception) {
            Log.w(TAG, "send failed", e)
        }
    }

    private class Server(port: Int) : WebSocketServer(InetSocketAddress("127.0.0.1", port)) {
        override fun onOpen(conn: WebSocket, handshake: ClientHandshake) {
            if (handshake.resourceDescriptor.trim('/') != token) {
                conn.close(4001, "bad token")
                return
            }
            client?.let { if (it !== conn) it.close() }
            client = conn
            framePending.set(false)
            lastConfig?.let { try { conn.send(it) } catch (_: Exception) {} }
            FrameBus.keyFrameRequester?.invoke()
        }

        override fun onClose(conn: WebSocket, code: Int, reason: String?, remote: Boolean) {
            if (client === conn) client = null
        }

        override fun onMessage(conn: WebSocket, message: String) {
            if (message == "f") framePending.set(false)
            if (message == "k") FrameBus.keyFrameRequester?.invoke()
            if (message == "j") FrameBus.modeSwitcher?.invoke("jpeg")
            if (message == "h") FrameBus.modeSwitcher?.invoke("h264")
            if (message == "v") FrameBus.modeSwitcher?.invoke("vp8")
        }

        override fun onMessage(conn: WebSocket, message: ByteBuffer) {}

        override fun onError(conn: WebSocket?, ex: Exception) {
            Log.w(TAG, "ws error", ex)
        }

        override fun onStart() {}
    }
}
