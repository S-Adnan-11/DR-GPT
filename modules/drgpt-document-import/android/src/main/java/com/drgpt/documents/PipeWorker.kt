package com.drgpt.documents

import android.content.*
import android.os.*
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import java.io.File
import java.io.InputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

// Only bounded pipes are writable by a remote process. The parent owns every output file.
internal class PipeWorker(private val context: Context, private val service: Class<*>) {
  private val cancelled = AtomicBoolean(false)
  @Volatile private var current: Run? = null

  private class Run {
    val connected = CountDownLatch(1)
    val dead = CountDownLatch(1)
    val replied = CountDownLatch(1)
    @Volatile var remote: Messenger? = null
    @Volatile var response: Bundle? = null
    @Volatile var bound = false
    @Volatile var dispatched = false
    val cancelled = AtomicBoolean(false)
    fun cancel() {
      cancelled.set(true)
      connected.countDown(); replied.countDown()
    }
    fun killAfterUnbind() {
      if (dispatched && !bound) try { remote?.send(Message.obtain(null, WorkerService.CANCEL)) } catch (_: Throwable) {}
    }
    fun terminated(): Boolean {
      if (!dispatched && !bound) return true
      return try { dead.await(1000, TimeUnit.MILLISECONDS) }
      catch (_: InterruptedException) { Thread.currentThread().interrupt(); false }
    }
  }

  fun cancel() { cancelled.set(true); current?.cancel() }
  fun close(): Boolean {
    cancel()
    val run = current ?: return true
    return run.terminated()
  }

  fun request(input: File?, output: File?, uri: String?, kind: Int, page: Int, pixels: Int, remaining: Long): Bundle {
    require(!cancelled.get() && current == null && remaining in 1..DocumentLimits.SESSION_MS)
    val deadline = SystemClock.elapsedRealtime() + remaining
    val run = Run(); current = run
    fun check() { check(!cancelled.get() && !run.cancelled.get() && SystemClock.elapsedRealtime() < deadline) { "document-cancelled" } }
    fun left(): Long { check(); return deadline - SystemClock.elapsedRealtime() }
    val connection = object : ServiceConnection {
      override fun onServiceConnected(name: ComponentName, binder: IBinder) {
        // Never replace a dispatched Binder with a service recreated after its death.
        if (run.remote != null) return
        try { binder.linkToDeath({ run.dead.countDown() }, 0) } catch (_: Throwable) { run.dead.countDown() }
        run.remote = Messenger(binder); run.connected.countDown()
        if (run.cancelled.get() || cancelled.get()) run.cancel()
      }
      override fun onServiceDisconnected(name: ComponentName) { run.dead.countDown(); run.connected.countDown() }
      override fun onBindingDied(name: ComponentName) { run.dead.countDown(); run.connected.countDown() }
      override fun onNullBinding(name: ComponentName) { run.connected.countDown() }
    }
    fun stop() {
      run.cancel()
      // Remove AUTO_CREATE ownership before requesting death, preventing an idle rebind.
      if (run.bound) try { context.unbindService(connection); run.bound = false } catch (_: Throwable) {}
      run.killAfterUnbind()
    }
    var source: ParcelFileDescriptor? = null
    var reader: ParcelFileDescriptor? = null
    var writer: ParcelFileDescriptor? = null
    try {
      run.bound = context.bindService(Intent(context, service), connection, Context.BIND_AUTO_CREATE)
      require(run.bound && run.connected.await(left(), TimeUnit.MILLISECONDS)); check()
      val pipe = ParcelFileDescriptor.createPipe(); reader = pipe[0]; writer = pipe[1]
      if (input != null) source = ParcelFileDescriptor.open(input, ParcelFileDescriptor.MODE_READ_ONLY)
      val reply = Messenger(object : Handler(Looper.getMainLooper()) {
        override fun handleMessage(message: Message) {
          if (message.what == WorkerService.RESULT) { run.response = Bundle(message.data); run.replied.countDown() }
        }
      })
      val remote = requireNotNull(run.remote)
      val message = Message.obtain(null, kind).apply {
        replyTo = reply
        data = Bundle().apply {
          putParcelable("input", source); putParcelable("output", writer); putString("uri", uri)
          putInt("page", page); putInt("maximumPixels", pixels); putLong("maximumMs", left())
        }
      }
      run.dispatched = true
      remote.send(message)
      // Binder has duplicated the descriptor. Keeping this write end open would prevent EOF.
      writer.close(); writer = null
      val bounded = DeadlineInput(requireNotNull(reader), deadline, ::check); reader = null
      val header: PipeProtocol.Header
      var copied = 0L
      bounded.use { stream ->
        header = PipeProtocol.read(stream, kind, pixels)
        if (kind == PipeProtocol.INSPECT) copied = PipeProtocol.copyPayload(stream, null, header, ::check)
        else requireNotNull(output).outputStream().use { destination -> copied = PipeProtocol.copyPayload(stream, destination, header, ::check) }
      }
      require(run.replied.await(left(), TimeUnit.MILLISECONDS)); check()
      require(run.response?.getBoolean("ok", false) == true)
      if (kind == PipeProtocol.COPY) require(run.response?.getLong("bytes", -1) == copied)
      stop()
      require(run.terminated() && !cancelled.get() && SystemClock.elapsedRealtime() < deadline)
      return Bundle().apply { putInt("pages", header.pages); putInt("width", header.width); putInt("height", header.height) }
    } finally {
      try { reader?.close() } catch (_: Throwable) {}; try { writer?.close() } catch (_: Throwable) {}; try { source?.close() } catch (_: Throwable) {}
      stop()
      // Never release ownership of a process whose termination has not been observed.
      // A never-dispatched, successfully unbound run holds no provider job or transferred FDs.
      if (run.terminated()) current = null
    }
  }

  private class DeadlineInput(descriptor: ParcelFileDescriptor, private val deadline: Long, private val check: () -> Unit) : InputStream() {
    private val source = ParcelFileDescriptor.AutoCloseInputStream(descriptor)
    private val poll = StructPollfd().apply { fd = descriptor.fileDescriptor; events = OsConstants.POLLIN.toShort() }
    override fun read(): Int { val single = ByteArray(1); return if (read(single, 0, 1) < 0) -1 else single[0].toInt() and 255 }
    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
      if (length == 0) return 0
      while (true) {
        check()
        val remaining = deadline - SystemClock.elapsedRealtime(); require(remaining > 0)
        poll.revents = 0
        if (Os.poll(arrayOf(poll), minOf(remaining, 100).toInt()) > 0) {
          require(poll.revents.toInt() and OsConstants.POLLNVAL == 0)
          // A sole reader and <=32KiB reads avoid waiting for a full payload after poll.
          return source.read(buffer, offset, minOf(length, 32 * 1024))
        }
      }
    }
    override fun close() { source.close() }
  }
}
