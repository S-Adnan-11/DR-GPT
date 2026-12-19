package com.drgpt.documents

import android.app.Service
import android.content.Intent
import android.os.*
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

// Every operation has one process, one worker and a main-loop watchdog. Never retry a job.
abstract class WorkerService : Service() {
  private val worker = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private val started = AtomicBoolean(false)
  protected abstract fun expectedProcess(): Boolean
  protected abstract fun process(kind: Int, data: Bundle, input: ParcelFileDescriptor?, output: ParcelFileDescriptor): Bundle

  private fun terminate() { if (expectedProcess()) android.os.Process.killProcess(android.os.Process.myPid()) }
  private val messenger = Messenger(object : Handler(Looper.getMainLooper()) {
    @Suppress("DEPRECATION")
    override fun handleMessage(message: Message) {
      if (!expectedProcess()) { stopSelf(); return }
      if (message.what == CANCEL) { terminate(); return }
      val data = Bundle(message.data)
      val remaining = data.getLong("maximumMs", 0)
      if (remaining !in 1..DocumentLimits.SESSION_MS || !started.compareAndSet(false, true) || message.replyTo == null) { terminate(); return }
      main.postDelayed({ terminate() }, remaining)
      val reply = message.replyTo
      val kind = message.what
      worker.execute {
        val input = data.getParcelable<ParcelFileDescriptor>("input")
        val output = data.getParcelable<ParcelFileDescriptor>("output")
        var result = Bundle().apply { putBoolean("ok", false) }
        try { result = process(kind, data, input, requireNotNull(output)); result.putBoolean("ok", true) }
        catch (_: Throwable) { /* Parser/provider errors may contain private data. */ }
        finally {
          try { input?.close() } catch (_: Throwable) {}; try { output?.close() } catch (_: Throwable) {}
          try { reply.send(Message.obtain(null, RESULT).apply { this.data = result }) } catch (_: Throwable) {}
          // The parent unbinds before cancellation/death to prevent AUTO_CREATE rebinds.
          // Its reply/EOF checks are followed by Binder-death acknowledgement. The watchdog stays armed.
        }
      }
    }
  })

  override fun onBind(intent: Intent?): IBinder = messenger.binder
  override fun onUnbind(intent: Intent?): Boolean { terminate(); return false }
  override fun onDestroy() { worker.shutdownNow(); super.onDestroy(); terminate() }
  companion object { const val CANCEL = 10; const val RESULT = 11 }
}
