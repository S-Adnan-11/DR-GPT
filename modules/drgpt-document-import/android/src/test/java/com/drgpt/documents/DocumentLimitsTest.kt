package com.drgpt.documents

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream

class DocumentLimitsTest {
  @Test fun signatureChecksUseBytesRatherThanTheFilename() {
    assertEquals("application/pdf", DocumentLimits.type("%PDF-1.7".toByteArray()))
    assertEquals("image/png", DocumentLimits.type(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10)))
    assertEquals("image/jpeg", DocumentLimits.type(byteArrayOf(-1, -40, -1, 0)))
    assertThrows(IllegalArgumentException::class.java) { DocumentLimits.type("<script>".toByteArray()) }
    assertThrows(IllegalArgumentException::class.java) { DocumentLimits.type(byteArrayOf()) }
  }
  @Test fun anOversizedChunkCannotBeWrittenPastTheBound() {
    val output = ByteArrayOutputStream()
    assertThrows(IllegalArgumentException::class.java) { DocumentLimits.copy(ByteArrayInputStream(ByteArray(9)), output, 8) {} }
    assertTrue(output.size() <= 8)
  }
  @Test fun cancellationRunsBeforeReadingOrWritingAChunk() {
    val output = ByteArrayOutputStream()
    assertThrows(IllegalStateException::class.java) { DocumentLimits.copy(ByteArrayInputStream(ByteArray(20)), output, 30) { error("cancelled") } }
    assertEquals(0, output.size())
  }
  @Test fun emptyDocumentsAreRejectedAndValidCopiesAreExact() {
    assertThrows(IllegalArgumentException::class.java) { DocumentLimits.copy(ByteArrayInputStream(byteArrayOf()), ByteArrayOutputStream(), 10) {} }
    val bytes = "%PDF-1.7 fictional".toByteArray(); val output = ByteArrayOutputStream()
    assertEquals(bytes.size.toLong(), DocumentLimits.copy(ByteArrayInputStream(bytes), output, bytes.size.toLong()) {})
    assertArrayEquals(bytes, output.toByteArray())
  }
}
