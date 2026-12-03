package cz.kushoven.stream

/**
 * Spojka mezi službou, která snímá obrazovku, a WebView s vysílačem.
 */
object FrameBus {
    interface Listener {
        fun onFrame(base64Jpeg: String)
        fun onCaptureStarted()
        fun onCaptureStopped()
    }

    @Volatile var listener: Listener? = null
    @Volatile var capturing: Boolean = false
    @Volatile var fps: Int = 15
}
