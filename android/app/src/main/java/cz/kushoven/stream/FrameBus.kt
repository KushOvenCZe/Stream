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
    /** "h264" = hardwarový enkodér (rychlé), "jpeg" = záloha. */
    @Volatile var mode: String = "h264"
    /** Vyžádá si od enkodéru klíčový snímek (když se připojí vysílač). */
    @Volatile var keyFrameRequester: (() -> Unit)? = null
    /** Přepne za běhu režim obrazu ("h264" / "jpeg"), když dekodér ve WebView selže. */
    @Volatile var modeSwitcher: ((String) -> Unit)? = null
}
