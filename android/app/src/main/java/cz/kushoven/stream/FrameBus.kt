package cz.kushoven.stream

/**
 * Stav snímání sdílený mezi službou a aktivitou.
 * Samotný obraz a zvuk jdou přes [MediaSocket].
 */
object FrameBus {
    interface Listener {
        fun onCaptureStarted()
        fun onCaptureStopped()
    }

    @Volatile var listener: Listener? = null
    @Volatile var capturing: Boolean = false
    @Volatile var fps: Int = 30
    @Volatile var withAudio: Boolean = true
}
