package com.drgpt.documents

import android.Manifest
import android.content.Context
import android.content.ComponentName
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.SystemClock
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.common.MlKit
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.ceil

class DocumentImportModule : Module() {
  // Keep OCR off until device evidence covers both local processing and SDK metrics transports.
  private val ocrQualified = false
  private val worker = Executors.newSingleThreadExecutor()
  private val deadlineWorker = Executors.newSingleThreadScheduledExecutor()
  private val cleanupWorker = Executors.newSingleThreadExecutor()
  private val sessions = ConcurrentHashMap<String, Session>()
  private val requests = ConcurrentHashMap<String, AtomicBoolean>()
  private val pending = ConcurrentHashMap<String, OncePromise>()
  private val startupClean = AtomicBoolean(false)
  private val context: Context get() = requireNotNull(appContext.reactContext)
  private val directory: File get() = File(context.noBackupFilesDir, "document-import").apply { mkdirs() }

  private class OncePromise(private val promise: Promise) : Promise {
    private val settled = AtomicBoolean(false)
    override fun resolve(value: Any?) { if (settled.compareAndSet(false, true)) promise.resolve(value) }
    override fun reject(code: String?, message: String?, cause: Throwable?) { if (settled.compareAndSet(false, true)) promise.reject(code, message, cause) }
  }
  private class Session(val id: String, val input: File, val type: String, val requestToken: AtomicBoolean, context: Context, private val onCancel: (Session) -> Unit) {
    val cancelled = AtomicBoolean(false)
    val deadline = SystemClock.elapsedRealtime() + DocumentLimits.SESSION_MS
    val pdf = PipeWorker(context, IsolatedPdfService::class.java)
    val copy = PipeWorker(context, DocumentCopyService::class.java)
    var page: File? = null
    var pageId: String? = null
    var width = 0
    var height = 0
    @Volatile var recognizer: TextRecognizer? = null
    fun check() { check(!cancelled.get() && SystemClock.elapsedRealtime() < deadline) { "document-cancelled" } }
    fun remaining(): Long { check(); return deadline - SystemClock.elapsedRealtime() }
    fun cancel() { if (cancelled.compareAndSet(false, true)) { onCancel(this); copy.cancel(); pdf.cancel() } }
    fun closeResources() { try { recognizer?.close() } catch (_: Throwable) {} }
  }

  override fun definition() = ModuleDefinition {
    Name("DRGPTDocumentImport")
    OnCreate { startupClean.set(cleanupPreviousFiles()) }
    OnDestroy {
      requests.values.forEach { it.set(true) }
      sessions.values.forEach { it.cancel() }
      worker.execute { sessions.values.toList().forEach(::removeSession) }
      deadlineWorker.shutdownNow(); worker.shutdown(); cleanupWorker.shutdown()
    }
    Function("capabilities") {
      mapOf("apiVersion" to 1, "offlineOCR" to (ocrQualified && offlineProfile()), "isolatedPDF" to isolatedServiceAvailable(), "maximumBytes" to DocumentLimits.INPUT_BYTES)
    }
    Function("begin") { id: String ->
      synchronized(requests) {
        if (!startupClean.get() || !id.matches(Regex("[a-zA-Z0-9_-]{1,100}")) || requests.isNotEmpty()) false
        else { requests[id] = AtomicBoolean(false); true }
      }
    }
    Function("cancel") { id: String -> requests[id]?.set(true); pending[id]?.let(::reject); sessions[id]?.cancel() }
    AsyncFunction("openAsync") { id: String, uri: String, expectedType: String, size: Double, promise: Promise ->
      val safe = OncePromise(promise)
      if (pending.putIfAbsent(id, safe) != null) { reject(safe); return@AsyncFunction }
      worker.execute {
        var session: Session? = null
        var requestToken: AtomicBoolean? = null
        try {
          val request = requireNotNull(requests[id]); requestToken = request; require(!request.get() && sessions.isEmpty())
          require(expectedType in listOf("application/pdf", "image/jpeg", "image/png") && size.isFinite() && size > 0 && size <= DocumentLimits.INPUT_BYTES && size % 1.0 == 0.0)
          require(uri.length in 1..4096 && isolatedServiceAvailable() && copyServiceAvailable())
          val source = Uri.parse(uri)
          require(source.scheme in listOf("content", "file"))
          if (source.scheme == "file") {
            val selected = File(requireNotNull(source.path)).canonicalFile
            require(selected.path.startsWith(context.cacheDir.canonicalPath + File.separator))
          }
          val input = ownedFile("input")
          session = Session(id, input, expectedType, request, context.applicationContext) { owner -> pending[id]?.let(::reject); cleanupWorker.execute { owner.closeResources() } }; sessions[id] = session
          val active = session
          if (request.get()) active.cancel()
          active.check()
          deadlineWorker.schedule({ active.cancel(); worker.execute { removeSession(active) } }, DocumentLimits.SESSION_MS, TimeUnit.MILLISECONDS)
          active.copy.request(null, input, source.toString(), PipeProtocol.COPY, 0, DocumentLimits.PIXELS, active.remaining())
          active.check()
          val actual = input.inputStream().use { stream ->
            val header = ByteArray(8); var count = 0
            while (count < header.size) { val read = stream.read(header, count, header.size - count); if (read < 0) break; count += read }
            DocumentLimits.type(header.copyOf(count))
          }
          require(actual == expectedType)
          safe.resolve(mapOf("id" to id, "type" to actual))
        } catch (_: Throwable) {
          val removed = session?.let(::removeSession) ?: true
          if (removed) requestToken?.let { requests.remove(id, it) }
          reject(safe)
        }
        finally { pending.remove(id, safe) }
      }
    }
    AsyncFunction("inspectAsync") { id: String, promise: Promise -> operation(id, promise) { session ->
      if (session.type == "application/pdf") {
        val result = session.pdf.request(session.input, null, null, PipeProtocol.INSPECT, 0, DocumentLimits.PIXELS, session.remaining())
        session.check(); mapOf("type" to session.type, "pages" to result.getInt("pages"), "encrypted" to false)
      } else {
        val dimensions = imageBounds(session.input)
        mapOf("type" to session.type, "pages" to 1, "encrypted" to false, "width" to dimensions.first, "height" to dimensions.second)
      }
    } }
    AsyncFunction("renderAsync") { id: String, page: Int, maximumPixels: Int, promise: Promise -> operation(id, promise) { session ->
      require(session.page == null && maximumPixels in 1..DocumentLimits.PIXELS)
      val rendered = ownedFile("page"); session.page = rendered; session.pageId = UUID.randomUUID().toString()
      if (session.type == "application/pdf") {
        val result = session.pdf.request(session.input, rendered, null, PipeProtocol.RENDER, page, maximumPixels, session.remaining())
        session.check(); session.width = result.getInt("width"); session.height = result.getInt("height")
      } else {
        require(page == 0)
        val bounds = imageBounds(session.input); var sample = 1
        while (ceil(bounds.first.toDouble() / sample) * ceil(bounds.second.toDouble() / sample) > maximumPixels) sample *= 2
        val decoded = requireNotNull(BitmapFactory.decodeFile(session.input.path, BitmapFactory.Options().apply { inSampleSize = sample; inPreferredConfig = Bitmap.Config.ARGB_8888 }))
        var oriented: Bitmap? = null
        try {
          val matrix = Matrix()
          val orientation = try { ExifInterface(session.input.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) } catch (_: Throwable) { ExifInterface.ORIENTATION_NORMAL }
          when (orientation) {
            2 -> matrix.setScale(-1f, 1f)
            3 -> matrix.setRotate(180f)
            4 -> matrix.setScale(1f, -1f)
            5 -> { matrix.setRotate(90f); matrix.postScale(-1f, 1f) }
            6 -> matrix.setRotate(90f)
            7 -> { matrix.setRotate(270f); matrix.postScale(-1f, 1f) }
            8 -> matrix.setRotate(270f)
          }
          val image = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true); oriented = image
          require(image.width.toLong() * image.height <= maximumPixels)
          require(image.rowBytes == image.width * 4 && image.byteCount.toLong() == image.width.toLong() * image.height * 4)
          val pixels = ByteBuffer.allocate(image.byteCount); image.copyPixelsToBuffer(pixels)
          rendered.outputStream().use { output -> output.write(pixels.array()) }
          session.width = image.width; session.height = image.height
        } finally { if (oriented !== decoded) oriented?.recycle(); decoded.recycle() }
      }
      session.check(); require(rendered.length() == session.width.toLong() * session.height * 4 && rendered.length() in 1..DocumentLimits.PAGE_BYTES && session.width.toLong() * session.height <= maximumPixels)
      mapOf("id" to session.id, "pageId" to session.pageId, "width" to session.width, "height" to session.height)
    } }
    AsyncFunction("recognizeAsync") { id: String, pageId: String, promise: Promise -> operation(id, promise) { session ->
      require(ocrQualified && offlineProfile() && pageId == session.pageId && session.page != null)
      require(session.width > 0 && session.height > 0 && session.width.toLong() * session.height <= DocumentLimits.PIXELS && session.page!!.length() == session.width.toLong() * session.height * 4)
      val bitmap = Bitmap.createBitmap(session.width, session.height, Bitmap.Config.ARGB_8888)
      try {
        bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(session.page!!.readBytes()))
        session.check(); require(bitmap.width.toLong() * bitmap.height <= DocumentLimits.PIXELS)
        MlKit.initialize(context)
        val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS); session.recognizer = recognizer
        val text = Tasks.await(recognizer.process(InputImage.fromBitmap(bitmap, 0)), session.remaining(), TimeUnit.MILLISECONDS).text
        session.check(); require(text.codePointCount(0, text.length) <= DocumentLimits.TEXT)
        text
      } finally { try { session.recognizer?.close() } catch (_: Throwable) {}; session.recognizer = null; bitmap.recycle() }
    } }
    AsyncFunction("closePageAsync") { id: String, pageId: String, promise: Promise -> operation(id, promise) { session ->
      require(session.pageId == pageId && ownedFiles().remove(session.page))
      session.page = null; session.pageId = null; true
    } }
    AsyncFunction("removeAsync") { id: String, promise: Promise ->
      val session = sessions[id]; val request = requests[id]
      session?.cancel(); request?.set(true)
      worker.execute {
        val removed = session?.let(::removeSession) ?: true
        if (removed) { request?.let { requests.remove(id, it) }; promise.resolve() } else reject(promise)
      }
    }
  }

  private fun operation(id: String, promise: Promise, work: (Session) -> Any?) {
    val safe = OncePromise(promise)
    if (pending.putIfAbsent(id, safe) != null) { reject(safe); return }
    worker.execute {
      val session = sessions[id]
      try { require(session != null); session.check(); val result = work(session); session.check(); safe.resolve(result) }
      catch (_: Throwable) { session?.let(::removeSession); reject(safe) }
      finally { pending.remove(id, safe) }
    }
  }
  private fun reject(promise: Promise) { promise.reject("E_DOCUMENT_IMPORT", "This document could not be read locally. Try a clear page or paste the text.", null) }
  private fun offlineProfile() = context.packageManager.checkPermission(Manifest.permission.INTERNET, context.packageName) != PackageManager.PERMISSION_GRANTED
  @Suppress("DEPRECATION")
  private fun isolatedServiceAvailable(): Boolean = try {
    val service = context.packageManager.getServiceInfo(ComponentName(context, IsolatedPdfService::class.java), 0)
    !service.exported && service.flags and ServiceInfo.FLAG_ISOLATED_PROCESS != 0
  } catch (_: Throwable) { false }
  @Suppress("DEPRECATION")
  private fun copyServiceAvailable(): Boolean = try {
    val service = context.packageManager.getServiceInfo(ComponentName(context, DocumentCopyService::class.java), 0)
    !service.exported && service.flags and ServiceInfo.FLAG_ISOLATED_PROCESS == 0 && service.processName == context.packageName + ":document_copy"
  } catch (_: Throwable) { false }
  private fun ownedFiles() = OwnedFiles(directory, { file ->
    try { if (OsConstants.S_ISDIR(Os.lstat(file.path).st_mode)) OwnedFiles.Status.DIRECTORY else OwnedFiles.Status.FILE }
    catch (error: ErrnoException) { if (error.errno == OsConstants.ENOENT) OwnedFiles.Status.MISSING else OwnedFiles.Status.UNKNOWN }
    catch (_: Throwable) { OwnedFiles.Status.UNKNOWN }
  })
  private fun ownedFile(extension: String) = ownedFiles().newFile(extension)
  private fun imageBounds(file: File): Pair<Int, Int> {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }; BitmapFactory.decodeFile(file.path, bounds)
    require(bounds.outWidth in 1..32768 && bounds.outHeight in 1..32768 && bounds.outWidth.toLong() * bounds.outHeight <= 100_000_000L)
    return Pair(bounds.outWidth, bounds.outHeight)
  }
  private fun removeSession(session: Session): Boolean {
    if (sessions[session.id] !== session) return true
    session.cancel()
    val copyStopped = session.copy.close(); val pdfStopped = session.pdf.close()
    val files = ownedFiles()
    val pageRemoved = files.remove(session.page)
    if (pageRemoved) { session.page = null; session.pageId = null }
    val inputRemoved = files.remove(session.input)
    if (!copyStopped || !pdfStopped || !pageRemoved || !inputRemoved) return false
    sessions.remove(session.id, session); requests.remove(session.id, session.requestToken)
    return true
  }
  private fun cleanupPreviousFiles(): Boolean = try { ownedFiles().cleanup() } catch (_: Throwable) { false }
}
