package com.drgpt.documents

import java.io.InputStream
import java.io.OutputStream

internal object DocumentLimits {
  const val INPUT_BYTES = 10L * 1024 * 1024
  const val PAGE_BYTES = 20L * 1024 * 1024
  const val PIXELS = 4_000_000
  const val PAGES = 10
  const val TEXT = 16_000
  const val SESSION_MS = 20_000L

  fun copy(input: InputStream, output: OutputStream, maximum: Long, check: () -> Unit): Long {
    val buffer = ByteArray(32 * 1024)
    var count = 0L
    while (true) {
      check()
      val size = input.read(buffer)
      if (size < 0) break
      count += size
      require(count <= maximum) { "document-limit" }
      output.write(buffer, 0, size)
    }
    require(count > 0) { "empty-document" }
    return count
  }

  fun type(header: ByteArray): String = when {
    header.size >= 5 && header.copyOfRange(0, 5).contentEquals("%PDF-".toByteArray()) -> "application/pdf"
    header.size >= 8 && header.copyOfRange(0, 8).contentEquals(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10)) -> "image/png"
    header.size >= 3 && header[0].toInt() == -1 && header[1].toInt() == -40 && header[2].toInt() == -1 -> "image/jpeg"
    else -> throw IllegalArgumentException("unsupported-document")
  }
}
