package com.drgpt.documents

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream

class PipeProtocolTest {
  private val rendered = PipeProtocol.Header(PipeProtocol.RENDER, 2, 2, 2, 16)
  @Test fun exactFixedHeaderRoundTripsWithoutAllocatingFromUntrustedCounts() {
    val bytes = ByteArrayOutputStream(); PipeProtocol.write(bytes, rendered)
    assertEquals(32, bytes.size())
    assertEquals(rendered, PipeProtocol.read(ByteArrayInputStream(bytes.toByteArray()), PipeProtocol.RENDER, 4))
    val wrongMagic = bytes.toByteArray().apply { this[0] = 0 }
    assertThrows(IllegalArgumentException::class.java) { PipeProtocol.read(ByteArrayInputStream(wrongMagic), PipeProtocol.RENDER, 4) }
  }
  @Test fun malformedHeadersAreRejectedBeforePayloadProcessing() {
    for (header in listOf(rendered.copy(width = -2), rendered.copy(width = 0), rendered.copy(width = Int.MAX_VALUE, height = Int.MAX_VALUE), rendered.copy(bytes = 15), rendered.copy(pages = 11), rendered.copy(kind = PipeProtocol.COPY))) {
      assertThrows(IllegalArgumentException::class.java) { PipeProtocol.validate(header, PipeProtocol.RENDER, DocumentLimits.PIXELS) }
    }
    assertThrows(IllegalArgumentException::class.java) { PipeProtocol.validate(rendered, PipeProtocol.RENDER, 3) }
  }
  @Test fun shortPayloadDoesNotBecomeAValidRenderedPage() {
    val output = ByteArrayOutputStream()
    assertThrows(IllegalArgumentException::class.java) { PipeProtocol.copyPayload(ByteArrayInputStream(ByteArray(15)), output, rendered) {} }
    assertEquals(15, output.size())
  }
  @Test fun extraBytesNeverWriteBeyondTheAcceptedPageSize() {
    val output = ByteArrayOutputStream()
    assertThrows(IllegalArgumentException::class.java) { PipeProtocol.copyPayload(ByteArrayInputStream(ByteArray(17)), output, rendered) {} }
    assertTrue(output.size() <= 16)
  }
  @Test fun exactPayloadIsPreservedAndInspectAcceptsNoPayload() {
    val input = ByteArray(16) { it.toByte() }; val output = ByteArrayOutputStream()
    assertEquals(16, PipeProtocol.copyPayload(ByteArrayInputStream(input), output, rendered) {})
    assertArrayEquals(input, output.toByteArray())
    val inspected = PipeProtocol.Header(PipeProtocol.INSPECT, 2, bytes = 0)
    assertEquals(0, PipeProtocol.copyPayload(ByteArrayInputStream(byteArrayOf()), null, inspected) {})
    assertThrows(IllegalArgumentException::class.java) { PipeProtocol.copyPayload(ByteArrayInputStream(byteArrayOf(1)), null, inspected) {} }
  }
  @Test fun endlessCopyCannotExceedTheInputBudget() {
    var written = 0L
    val endless = object : InputStream() {
      override fun read(): Int = 1
      override fun read(buffer: ByteArray, offset: Int, length: Int): Int { java.util.Arrays.fill(buffer, offset, offset + length, 1.toByte()); return length }
    }
    val counter = object : java.io.OutputStream() {
      override fun write(value: Int) { written++ }
      override fun write(buffer: ByteArray, offset: Int, length: Int) { written += length }
    }
    assertThrows(IllegalArgumentException::class.java) { PipeProtocol.copyPayload(endless, counter, PipeProtocol.Header(PipeProtocol.COPY)) {} }
    assertEquals(DocumentLimits.INPUT_BYTES, written)
  }
  @Test fun cancellationBeforePayloadDoesNotReadOrWrite() {
    var reads = 0
    val input = object : InputStream() { override fun read(): Int { reads++; return 0 } }
    val output = ByteArrayOutputStream()
    assertThrows(IllegalStateException::class.java) { PipeProtocol.copyPayload(input, output, rendered) { error("cancelled") } }
    assertEquals(0, reads); assertEquals(0, output.size())
  }
}
