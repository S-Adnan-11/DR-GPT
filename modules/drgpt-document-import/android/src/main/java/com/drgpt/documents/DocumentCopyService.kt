package com.drgpt.documents

import android.app.ActivityManager
import android.app.Application
import android.net.Uri
import android.os.*
import java.io.File

// Same UID is required for the selected content URI's read grant. No parsing happens here.
class DocumentCopyService : WorkerService() {
  override fun expectedProcess(): Boolean {
    val expected = "$packageName:document_copy"
    val actual = if (Build.VERSION.SDK_INT >= 28) Application.getProcessName()
      else (getSystemService(ACTIVITY_SERVICE) as ActivityManager).runningAppProcesses?.firstOrNull { it.pid == android.os.Process.myPid() }?.processName
    return applicationInfo.uid == android.os.Process.myUid() && actual == expected
  }

  override fun process(kind: Int, data: Bundle, input: ParcelFileDescriptor?, output: ParcelFileDescriptor): Bundle {
    require(kind == PipeProtocol.COPY && input == null)
    val value = requireNotNull(data.getString("uri")); require(value.length in 1..4096)
    val uri = Uri.parse(value); require(uri.scheme in listOf("content", "file"))
    if (uri.scheme == "file") require(File(requireNotNull(uri.path)).canonicalPath.startsWith(cacheDir.canonicalPath + File.separator))
    // Hard cancellation terminates this process; never block its main-loop watchdog in a provider's cancel callback.
    val descriptor = requireNotNull(contentResolver.openFileDescriptor(uri, "r", null))
    require(descriptor.statSize <= DocumentLimits.INPUT_BYTES)
    var count = 0L
    ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { source ->
      ParcelFileDescriptor.AutoCloseOutputStream(output).use { destination ->
        PipeProtocol.write(destination, PipeProtocol.Header(PipeProtocol.COPY))
        count = DocumentLimits.copy(source, destination, DocumentLimits.INPUT_BYTES) {}
      }
    }
    return Bundle().apply { putLong("bytes", count) }
  }
}
