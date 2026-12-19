package com.drgpt.documents

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.*
import java.nio.ByteBuffer
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.sqrt

// The isolated UID receives a read-only PDF and a pipe, never a parent-file write FD.
class IsolatedPdfService : WorkerService() {
  override fun expectedProcess() = applicationInfo.uid != android.os.Process.myUid()

  override fun process(kind: Int, data: Bundle, input: ParcelFileDescriptor?, output: ParcelFileDescriptor): Bundle {
    require(kind in listOf(PipeProtocol.INSPECT, PipeProtocol.RENDER) && input != null && input.statSize in 1..DocumentLimits.INPUT_BYTES)
    PdfRenderer(input).use { renderer ->
      require(renderer.pageCount in 1..DocumentLimits.PAGES)
      ParcelFileDescriptor.AutoCloseOutputStream(output).use { destination ->
        if (kind == PipeProtocol.INSPECT) PipeProtocol.write(destination, PipeProtocol.Header(kind, renderer.pageCount, bytes = 0))
        else {
          val index = data.getInt("page", -1); val maximum = data.getInt("maximumPixels", 0)
          require(index in 0 until renderer.pageCount && maximum in 1..DocumentLimits.PIXELS)
          renderer.openPage(index).use { page ->
            require(page.width > 0 && page.height > 0)
            val scale = min(2.0, sqrt(maximum.toDouble() / (page.width.toDouble() * page.height)))
            val width = floor(page.width * scale).toInt().coerceAtLeast(1)
            val height = floor(page.height * scale).toInt().coerceAtLeast(1)
            val header = PipeProtocol.validate(PipeProtocol.Header(kind, renderer.pageCount, width, height, width.toLong() * height * 4), kind, maximum)
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            try {
              bitmap.eraseColor(Color.WHITE)
              page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
              require(bitmap.rowBytes == width * 4 && bitmap.byteCount.toLong() == header.bytes)
              PipeProtocol.write(destination, header)
              val pixels = ByteBuffer.allocate(bitmap.byteCount)
              bitmap.copyPixelsToBuffer(pixels); destination.write(pixels.array())
            } finally { bitmap.recycle() }
          }
        }
      }
    }
    return Bundle()
  }
}
