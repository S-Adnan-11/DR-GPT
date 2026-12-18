package com.drgpt.documents

import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.InputStream
import java.io.OutputStream

internal object PipeProtocol {
  const val COPY = 1
  const val INSPECT = 2
  const val RENDER = 3
  private const val MAGIC = 0x44524750
  private const val VERSION = 1

  data class Header(val kind: Int, val pages: Int = 0, val width: Int = 0, val height: Int = 0, val bytes: Long = -1)

  fun validate(header: Header, expected: Int, maximumPixels: Int): Header {
    require(header.kind == expected)
    when (expected) {
      COPY -> require(header.pages == 0 && header.width == 0 && header.height == 0 && header.bytes == -1L)
      INSPECT -> require(header.pages in 1..DocumentLimits.PAGES && header.width == 0 && header.height == 0 && header.bytes == 0L)
      RENDER -> {
        require(header.pages in 1..DocumentLimits.PAGES && header.width > 0 && header.height > 0 && maximumPixels in 1..DocumentLimits.PIXELS)
        val pixels = header.width.toLong() * header.height.toLong()
        require(pixels in 1..maximumPixels.toLong())
        require(header.bytes == pixels * 4 && header.bytes <= DocumentLimits.PAGE_BYTES)
      }
      else -> error("unsupported-operation")
    }
    return header
  }

  fun write(output: OutputStream, header: Header) {
    DataOutputStream(output).apply {
      writeInt(MAGIC); writeInt(VERSION); writeInt(header.kind); writeInt(header.pages)
      writeInt(header.width); writeInt(header.height); writeLong(header.bytes); flush()
    }
  }

  fun read(input: InputStream, expected: Int, maximumPixels: Int): Header {
    val data = DataInputStream(input)
    require(data.readInt() == MAGIC && data.readInt() == VERSION)
    return validate(Header(data.readInt(), data.readInt(), data.readInt(), data.readInt(), data.readLong()), expected, maximumPixels)
  }

  fun copyPayload(input: InputStream, output: OutputStream?, header: Header, check: () -> Unit): Long {
    check()
    if (header.kind == INSPECT) { require(output == null && input.read() == -1); return 0 }
    require(output != null)
    val count = DocumentLimits.copy(input, output, if (header.kind == COPY) DocumentLimits.INPUT_BYTES else header.bytes, check)
    if (header.kind == RENDER) require(count == header.bytes)
    return count
  }
}
