package cz.kushoven.stream

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.ImageReader
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.view.Surface
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import android.util.DisplayMetrics
import android.util.Log
import android.view.Display
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min

/**
 * Služba na popředí, která snímá obrazovku (MediaProjection) a posílá
 * JPEG snímky do vysílače ve WebView.
 */
class CaptureService : Service() {

    companion object {
        const val EXTRA_CODE = "code"
        const val EXTRA_DATA = "data"
        const val ACTION_STOP = "cz.kushoven.stream.STOP"
        const val CHANNEL_STREAM = "stream"
        const val CHANNEL_CHAT = "chat"
        private const val NOTIF_ID = 1
        private const val MAX_LONG_SIDE = 1280
        private const val JPEG_QUALITY = 55
        private const val TAG = "CaptureService"

        fun createChannels(ctx: Context) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_STREAM, "Vysílání", NotificationManager.IMPORTANCE_LOW)
            )
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_CHAT, "Zprávy z chatu", NotificationManager.IMPORTANCE_HIGH)
            )
        }
    }

    private lateinit var thread: HandlerThread
    private lateinit var handler: Handler

    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private var width = 0
    private var height = 0

    private var bitmap: Bitmap? = null
    private val jpeg = ByteArrayOutputStream(256 * 1024)
    private var lastJpeg: ByteArray? = null
    private var lastSentAt = 0L
    private var running = false

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            handler.post { stopCapture() ; stopSelf() }
        }
    }

    // Pravidelně (v pevném rytmu) si vezme nejnovější snímek obrazovky.
    private var nextTick = 0L
    private val ticker = object : Runnable {
        override fun run() {
            if (!running) return
            if (encoder != null) {
                // H.264: snímky jdou samy z enkodéru, tady jen hlídáme otočení.
                resizeIfNeeded()
                handler.postDelayed(this, 1000)
                return
            }
            val interval = 1000L / FrameBus.fps.coerceIn(5, 60)
            val now = SystemClock.uptimeMillis()
            if (nextTick == 0L || now - nextTick > interval * 3) nextTick = now
            // Pojistka: zhruba jednou za sekundu zkontroluj, jestli se displej neotočil.
            if (++tickCount % 30 == 0) resizeIfNeeded()
            grabFrame()
            nextTick += interval
            handler.postAtTime(this, nextTick)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        thread = HandlerThread("capture").also { it.start() }
        handler = Handler(thread.looper)
        createChannels(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            handler.post { stopCapture() }
            stopSelf()
            return START_NOT_STICKY
        }

        startAsForeground()

        val code = intent?.getIntExtra(EXTRA_CODE, 0) ?: 0
        val data: Intent? = if (Build.VERSION.SDK_INT >= 33) {
            intent?.getParcelableExtra(EXTRA_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION") intent?.getParcelableExtra(EXTRA_DATA)
        }
        if (data == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        handler.post {
            try {
                val mpm = getSystemService(MediaProjectionManager::class.java)
                val p = mpm.getMediaProjection(code, data)
                if (p == null) {
                    stopSelf(); return@post
                }
                projection = p
                p.registerCallback(projectionCallback, handler)
                setupDisplay()
                FrameBus.keyFrameRequester = { requestKeyFrame() }
                FrameBus.modeSwitcher = { m -> switchMode(m) }
                getSystemService(DisplayManager::class.java).registerDisplayListener(displayListener, handler)
                startAudio()
                running = true
                FrameBus.capturing = true
                FrameBus.listener?.onCaptureStarted()
                handler.post(ticker)
            } catch (e: Exception) {
                Log.e(TAG, "start failed", e)
                stopCapture()
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private fun startAsForeground() {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stop = PendingIntent.getService(
            this, 1, Intent(this, CaptureService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val notif: Notification = Notification.Builder(this, CHANNEL_STREAM)
            .setSmallIcon(R.drawable.ic_notif)
            .setContentTitle("Vysíláš obrazovku")
            .setContentText("Diváci vidí, co je na displeji.")
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Ukončit", stop).build())
            .build()

        if (Build.VERSION.SDK_INT >= 29) {
            var type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            if (Build.VERSION.SDK_INT >= 30 &&
                ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            ) {
                // Aby mikrofon ve WebView fungoval i když je aplikace na pozadí.
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            startForeground(NOTIF_ID, notif, type)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun screenSize(): Pair<Int, Int> {
        val dm = getSystemService(DisplayManager::class.java)
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        dm.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(metrics)
        val w = metrics.widthPixels
        val h = metrics.heightPixels
        val scale = min(1f, MAX_LONG_SIDE.toFloat() / max(w, h))
        // Násobky 16 – hardwarové enkodéry je mají nejradši.
        val tw = ((w * scale).toInt() / 16) * 16
        val th = ((h * scale).toInt() / 16) * 16
        return tw to th
    }

    private fun useH264() = FrameBus.mode == "h264" || FrameBus.mode == "vp8"

    private fun setupDisplay() {
        val (w, h) = screenSize()
        width = w; height = h
        val surface = if (useH264()) {
            try {
                startEncoder(w, h)
            } catch (e: Exception) {
                // Enkodér nejde spustit – přepni na záložní JPEG režim.
                Log.w(TAG, "H.264 unavailable, falling back to JPEG", e)
                FrameBus.mode = "jpeg"
                ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3).also { reader = it }.surface
            }
        } else {
            ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3).also { reader = it }.surface
        }
        display = projection!!.createVirtualDisplay(
            "stistkar-stream", w, h, resources.displayMetrics.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, handler
        )
    }

    // Při otočení telefonu přepočítá rozměry.
    private fun resizeIfNeeded() {
        val d = display ?: return
        val (w, h) = screenSize()
        if (w == width && h == height) return
        width = w; height = h
        lastJpeg = null
        if (encoder != null) {
            val oldEnc = encoder
            val oldSurface = encoderSurface
            val surface = startEncoder(w, h)
            d.resize(w, h, resources.displayMetrics.densityDpi)
            d.surface = surface
            releaseEncoder(oldEnc, oldSurface)
        } else {
            val old = reader
            val r = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3)
            d.resize(w, h, resources.displayMetrics.densityDpi)
            d.surface = r.surface
            reader = r
            old?.close()
        }
    }

    // ---------- hardwarový H.264 enkodér ----------
    private var encoder: MediaCodec? = null
    private var encoderSurface: Surface? = null
    @Volatile private var codecConfig: ByteArray? = null

    private var encoderMime = MediaFormat.MIMETYPE_VIDEO_AVC

    // Hardwarový enkodér pro daný formát (softwarové Google enkodéry jsou na 60 fps pomalé).
    private fun hardwareEncoderName(mime: String): String? {
        val list = android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS)
        for (info in list.codecInfos) {
            if (!info.isEncoder) continue
            if (info.supportedTypes.none { it.equals(mime, ignoreCase = true) }) continue
            val name = info.name.lowercase()
            val hw = if (Build.VERSION.SDK_INT >= 29) info.isHardwareAccelerated
                     else !(name.startsWith("omx.google") || name.startsWith("c2.android"))
            if (hw) return info.name
        }
        return null
    }

    // VP8 je preferovaný: stránka ve WebView ho umí dekódovat softwarově, takže
    // funguje i na pozadí (hardwarový dekodér H.264 Android na pozadí odebírá).
    private fun startEncoder(w: Int, h: Int): Surface {
        if (FrameBus.mode == "vp8") {
            val vp8 = hardwareEncoderName(MediaFormat.MIMETYPE_VIDEO_VP8)
            if (vp8 != null) {
                try {
                    return startEncoderMime(w, h, MediaFormat.MIMETYPE_VIDEO_VP8, vp8)
                } catch (e: Exception) {
                    Log.w(TAG, "VP8 encoder failed, using H.264", e)
                }
            }
            FrameBus.mode = "h264"
        }
        return startEncoderMime(w, h, MediaFormat.MIMETYPE_VIDEO_AVC, null)
    }

    private fun startEncoderMime(w: Int, h: Int, mime: String, codecName: String?): Surface {
        val isAvc = mime == MediaFormat.MIMETYPE_VIDEO_AVC
        val format = MediaFormat.createVideoFormat(mime, w, h).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, 8_000_000) // jen uvnitř telefonu, kvalita navrch
            setInteger(MediaFormat.KEY_FRAME_RATE, FrameBus.fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
            // Když se obraz nemění, opakuj poslední snímek (10× za s), ať stream nezamrzne.
            setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000L)
            // Displej může mít 120 Hz – do enkodéru pouštěj max. nastavené FPS.
            if (Build.VERSION.SDK_INT >= 29) setFloat(MediaFormat.KEY_MAX_FPS_TO_ENCODER, FrameBus.fps.toFloat())
            if (isAvc) setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline)
            if (Build.VERSION.SDK_INT >= 30) setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
        }
        val codec = if (codecName != null) MediaCodec.createByCodecName(codecName) else MediaCodec.createEncoderByType(mime)
        val callback = object : MediaCodec.Callback() {
            override fun onInputBufferAvailable(c: MediaCodec, index: Int) {}
            override fun onOutputFormatChanged(c: MediaCodec, format: MediaFormat) {}
            override fun onError(c: MediaCodec, e: MediaCodec.CodecException) {
                Log.e(TAG, "encoder error", e)
            }
            override fun onOutputBufferAvailable(c: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
                try {
                    if (c !== encoder) return // výstup starého enkodéru (po otočení) zahodit
                    val buf = c.getOutputBuffer(index) ?: return
                    if (info.size > 0) {
                        buf.position(info.offset)
                        buf.limit(info.offset + info.size)
                        val data = ByteArray(info.size)
                        buf.get(data)
                        if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
                            codecConfig = data // SPS + PPS
                        } else {
                            val key = info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0
                            val cfg = codecConfig
                            val out = if (key && cfg != null) cfg + data else data
                            MediaSocket.sendH264(out, key, info.presentationTimeUs)
                        }
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "output failed", e)
                } finally {
                    try { c.releaseOutputBuffer(index, false) } catch (_: Exception) {}
                }
            }
        }
        codec.setCallback(callback, handler)
        try {
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        } catch (e: Exception) {
            // Některé enkodéry nesnesou volitelné klíče – zkus to bez nich.
            Log.w(TAG, "configure failed, retrying with basic format", e)
            codec.reset()
            codec.setCallback(callback, handler)
            val basic = MediaFormat.createVideoFormat(mime, w, h).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, 8_000_000)
                setInteger(MediaFormat.KEY_FRAME_RATE, FrameBus.fps)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
                setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000L)
            }
            try {
                codec.configure(basic, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            } catch (e2: Exception) {
                codec.release()
                throw e2
            }
        }
        val surface = codec.createInputSurface()
        codec.start()
        encoder = codec
        encoderSurface = surface
        encoderMime = mime
        codecConfig = null
        MediaSocket.sendConfig(w, h, if (isAvc) 1 else 2)
        return surface
    }

    // Přepnutí režimu za běhu (WebView si o to řekne, když mu nejde dekodér).
    private fun switchMode(mode: String) {
        handler.post {
            val d = display ?: return@post
            try {
                if (mode == "jpeg" && encoder != null) {
                    val r = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 3)
                    d.surface = r.surface
                    reader = r
                    releaseEncoder(encoder, encoderSurface)
                    encoder = null; encoderSurface = null; codecConfig = null
                    FrameBus.mode = "jpeg"
                    nextTick = 0L
                    handler.removeCallbacks(ticker)
                    handler.post(ticker)
                } else if (mode == "h264" || mode == "vp8") {
                    val wantMime = if (mode == "vp8") MediaFormat.MIMETYPE_VIDEO_VP8 else MediaFormat.MIMETYPE_VIDEO_AVC
                    if (encoder != null && encoderMime == wantMime) return@post
                    val oldEnc = encoder
                    val oldSurface = encoderSurface
                    FrameBus.mode = mode
                    val surface = startEncoder(width, height)
                    d.surface = surface
                    releaseEncoder(oldEnc, oldSurface)
                    reader?.close(); reader = null
                    lastJpeg = null
                }
            } catch (e: Exception) {
                Log.w(TAG, "mode switch failed", e)
            }
        }
    }

    fun requestKeyFrame() {
        handler.post {
            try {
                encoder?.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) })
            } catch (_: Exception) {}
        }
    }

    private fun releaseEncoder(codec: MediaCodec?, surface: Surface?) {
        try { codec?.stop() } catch (_: Exception) {}
        try { codec?.release() } catch (_: Exception) {}
        try { surface?.release() } catch (_: Exception) {}
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        handler.postDelayed({ if (running) resizeIfNeeded() }, 300)
    }

    // Spolehlivější hlídání otočení displeje (některé systémy, třeba HyperOS,
    // službě změnu konfigurace neohlásí).
    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) {}
        override fun onDisplayRemoved(displayId: Int) {}
        override fun onDisplayChanged(displayId: Int) {
            if (displayId == Display.DEFAULT_DISPLAY && running) handler.postDelayed({ if (running) resizeIfNeeded() }, 150)
        }
    }
    private var tickCount = 0

    private fun grabFrame() {
        val r = reader ?: return
        val image = try { r.acquireLatestImage() } catch (e: Exception) { null }
        val now = SystemClock.uptimeMillis()
        if (image == null) {
            // Obraz se nemění – jednou za sekundu pošli poslední snímek (kvůli novým divákům).
            val last = lastJpeg
            if (last != null && now - lastSentAt > 1000) send(last, now)
            return
        }
        try {
            val plane = image.planes[0]
            val rowPixels = plane.rowStride / plane.pixelStride
            var bmp = bitmap
            if (bmp == null || bmp.width != rowPixels || bmp.height != image.height) {
                bmp?.recycle()
                bmp = Bitmap.createBitmap(rowPixels, image.height, Bitmap.Config.ARGB_8888)
                bitmap = bmp
            }
            plane.buffer.rewind()
            bmp!!.copyPixelsFromBuffer(plane.buffer)
            val out = if (rowPixels != image.width) Bitmap.createBitmap(bmp, 0, 0, image.width, image.height) else bmp
            jpeg.reset()
            out.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, jpeg)
            if (out !== bmp) out.recycle()
            val bytes = jpeg.toByteArray()
            lastJpeg = bytes
            send(bytes, now)
        } catch (e: Exception) {
            Log.w(TAG, "frame failed", e)
        } finally {
            image.close()
        }
    }

    private fun send(bytes: ByteArray, now: Long) {
        lastSentAt = now
        MediaSocket.sendVideo(bytes, now)
    }

    // ---------- zvuk z telefonu (Android 10+) ----------
    private var audioThread: Thread? = null
    @Volatile private var audioRunning = false

    private fun startAudio() {
        if (Build.VERSION.SDK_INT < 29 || !FrameBus.withAudio) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return
        val p = projection ?: return
        try {
            val config = AudioPlaybackCaptureConfiguration.Builder(p)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .build()
            val format = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(48000)
                .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
                .build()
            val minBuf = AudioRecord.getMinBufferSize(48000, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT)
            val record = AudioRecord.Builder()
                .setAudioFormat(format)
                .setBufferSizeInBytes(max(minBuf, 3840 * 8))
                .setAudioPlaybackCaptureConfig(config)
                .build()
            audioRunning = true
            audioThread = Thread({
                val chunk = ByteArray(3840) // 20 ms: 960 vzorků × 2 kanály × 2 bajty
                try {
                    record.startRecording()
                    while (audioRunning) {
                        var off = 0
                        while (off < chunk.size && audioRunning) {
                            val n = record.read(chunk, off, chunk.size - off)
                            if (n <= 0) break
                            off += n
                        }
                        if (off == chunk.size) MediaSocket.sendAudio(chunk, off)
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "audio failed", e)
                } finally {
                    try { record.stop() } catch (_: Exception) {}
                    record.release()
                }
            }, "playback-capture").also {
                it.priority = Thread.MAX_PRIORITY
                it.start()
            }
        } catch (e: Exception) {
            Log.w(TAG, "audio capture unavailable", e)
        }
    }

    private fun stopAudio() {
        audioRunning = false
        audioThread?.join(500)
        audioThread = null
    }

    private fun stopCapture() {
        if (!running && projection == null) return
        running = false
        try { getSystemService(DisplayManager::class.java).unregisterDisplayListener(displayListener) } catch (_: Exception) {}
        stopAudio()
        nextTick = 0L
        handler.removeCallbacks(ticker)
        try { display?.release() } catch (_: Exception) {}
        display = null
        try { reader?.close() } catch (_: Exception) {}
        reader = null
        releaseEncoder(encoder, encoderSurface)
        encoder = null
        encoderSurface = null
        codecConfig = null
        FrameBus.keyFrameRequester = null
        FrameBus.modeSwitcher = null
        projection?.let {
            try { it.unregisterCallback(projectionCallback) } catch (_: Exception) {}
            try { it.stop() } catch (_: Exception) {}
        }
        projection = null
        lastJpeg = null
        bitmap?.recycle(); bitmap = null
        FrameBus.capturing = false
        FrameBus.listener?.onCaptureStopped()
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    override fun onDestroy() {
        handler.post { stopCapture() }
        thread.quitSafely()
        super.onDestroy()
    }
}
