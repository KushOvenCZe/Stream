package cz.kushoven.stream

import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build

/** Vyhledání video enkodérů v telefonu. */
object Codecs {
    /** Hardwarový enkodér pro daný formát (softwarové Google enkodéry jsou na vysoké fps pomalé). */
    fun hardwareEncoder(mime: String): String? {
        val list = MediaCodecList(MediaCodecList.REGULAR_CODECS)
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

    /** Jakýkoli enkodér pro daný formát (i softwarový). */
    fun anyEncoder(mime: String): String? {
        val list = MediaCodecList(MediaCodecList.REGULAR_CODECS)
        return list.codecInfos.firstOrNull { it.isEncoder && it.supportedTypes.any { t -> t.equals(mime, true) } }?.name
    }

    fun hasHardwareVp8(): Boolean = hardwareEncoder(MediaFormat.MIMETYPE_VIDEO_VP8) != null
}
