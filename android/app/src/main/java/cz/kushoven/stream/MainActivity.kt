package cz.kushoven.stream

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader

class MainActivity : ComponentActivity(), FrameBus.Listener {

    companion object {
        private const val START_URL = "https://appassets.androidplatform.net/assets/vysilac.html"
        private const val ASSET_HOST = "appassets.androidplatform.net"
    }

    private lateinit var web: WebView
    private var pendingWebRequest: PermissionRequest? = null
    private var chatNotifId = 100

    private val projectionLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
            val data = res.data
            if (res.resultCode == RESULT_OK && data != null) {
                val i = Intent(this, CaptureService::class.java)
                    .putExtra(CaptureService.EXTRA_CODE, res.resultCode)
                    .putExtra(CaptureService.EXTRA_DATA, data)
                ContextCompat.startForegroundService(this, i)
            } else {
                js("window.onNativeCaptureDenied && window.onNativeCaptureDenied()")
            }
        }

    private val permLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            pendingWebRequest?.let { grantWebRequest(it) }
            pendingWebRequest = null
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CaptureService.createChannels(this)

        web = WebView(this)
        setContentView(web)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            // Dovolí spojení na místní kanál ws://127.0.0.1.
            mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        }
        Thread { MediaSocket.start() }.start()
        // Ať se WebView nezpomalí, když je aplikace na pozadí a streamuje se.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)

        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == ASSET_HOST) return false
                startActivity(Intent(Intent.ACTION_VIEW, request.url))
                return true
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread { handleWebPermission(request) }
            }
        }

        web.addJavascriptInterface(Bridge(), "AndroidCapture")
        FrameBus.listener = this

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                moveTaskToBack(true) // aplikace se nezavře, stream běží dál
            }
        })

        web.loadUrl(START_URL)
        askStartupPermissions()
    }

    private fun askStartupPermissions() {
        val wanted = mutableListOf(Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
        val missing = wanted.filter { !has(it) }
        if (missing.isNotEmpty()) permLauncher.launch(missing.toTypedArray())
    }

    private fun has(p: String) =
        ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    private fun androidPermFor(resource: String): String? = when (resource) {
        PermissionRequest.RESOURCE_AUDIO_CAPTURE -> Manifest.permission.RECORD_AUDIO
        PermissionRequest.RESOURCE_VIDEO_CAPTURE -> Manifest.permission.CAMERA
        else -> null
    }

    private fun handleWebPermission(request: PermissionRequest) {
        val missing = request.resources.mapNotNull { androidPermFor(it) }.filter { !has(it) }
        if (missing.isEmpty()) {
            grantWebRequest(request)
        } else {
            pendingWebRequest?.deny()
            pendingWebRequest = request
            permLauncher.launch(missing.toTypedArray())
        }
    }

    private fun grantWebRequest(request: PermissionRequest) {
        val ok = request.resources.filter { r -> androidPermFor(r)?.let { has(it) } ?: false }
        if (ok.isEmpty()) request.deny() else request.grant(ok.toTypedArray())
    }

    private fun js(code: String) {
        runOnUiThread { if (!isDestroyed) web.evaluateJavascript(code, null) }
    }

    // ---------- FrameBus.Listener ----------

    override fun onCaptureStarted() {
        js("window.onNativeCaptureStarted && window.onNativeCaptureStarted()")
    }

    override fun onCaptureStopped() {
        MediaSocket.resetPending()
        js("window.onNativeCaptureStopped && window.onNativeCaptureStopped()")
    }

    override fun onDestroy() {
        if (FrameBus.listener === this) FrameBus.listener = null
        stopCaptureService()
        web.destroy()
        super.onDestroy()
    }

    private fun stopCaptureService() {
        if (!FrameBus.capturing) return
        try {
            startService(Intent(this, CaptureService::class.java).setAction(CaptureService.ACTION_STOP))
        } catch (_: Exception) {
        }
    }

    // ---------- most pro JavaScript ----------

    inner class Bridge {
        @JavascriptInterface
        fun port(): Int = MediaSocket.port

        @JavascriptInterface
        fun token(): String = MediaSocket.token

        @JavascriptInterface
        fun canCaptureAudio(): Boolean = Build.VERSION.SDK_INT >= 29

        @JavascriptInterface
        fun setLongSide(px: Int) {
            FrameBus.longSide = px.coerceIn(640, 2400)
        }

        @JavascriptInterface
        fun start(fps: Int, withAudio: Boolean, mode: String) {
            FrameBus.fps = fps.coerceIn(5, 60)
            FrameBus.withAudio = withAudio
            // "auto": hardwarový VP8, když ho telefon má (funguje i na pozadí), jinak hardwarový H.264.
            FrameBus.mode = when (mode) {
                "jpeg" -> "jpeg"
                "vp8" -> "vp8"
                "auto" -> if (Codecs.hasHardwareVp8()) "vp8" else "h264"
                else -> "h264"
            }
            runOnUiThread {
                if (FrameBus.capturing) {
                    onCaptureStarted()
                } else {
                    val mpm = getSystemService(MediaProjectionManager::class.java)
                    projectionLauncher.launch(mpm.createScreenCaptureIntent())
                }
            }
        }

        @JavascriptInterface
        fun stop() {
            runOnUiThread { stopCaptureService() }
        }

        @JavascriptInterface
        fun notifyChat(name: String, text: String) {
            if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) return
            val open = PendingIntent.getActivity(
                this@MainActivity, 0, Intent(this@MainActivity, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            val n = Notification.Builder(this@MainActivity, CaptureService.CHANNEL_CHAT)
                .setSmallIcon(R.drawable.ic_notif)
                .setContentTitle(name)
                .setContentText(text)
                .setStyle(Notification.BigTextStyle().bigText(text))
                .setContentIntent(open)
                .setAutoCancel(true)
                .setTimeoutAfter(15000)
                .build()
            getSystemService(NotificationManager::class.java).notify(chatNotifId++, n)
            if (chatNotifId > 140) chatNotifId = 100
        }

        @JavascriptInterface
        fun share(text: String) {
            runOnUiThread {
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                startActivity(Intent.createChooser(send, "Poslat odkaz divákům"))
            }
        }
    }
}
