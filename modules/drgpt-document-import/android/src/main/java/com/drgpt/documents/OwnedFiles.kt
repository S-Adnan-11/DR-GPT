package com.drgpt.documents

import java.io.File
import java.util.UUID

internal class OwnedFiles(private val directory: File, private val inspect: (File) -> Status, private val delete: (File) -> Boolean = { it.delete() }) {
  enum class Status { MISSING, FILE, DIRECTORY, UNKNOWN }
  private val pattern = Regex("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\\.(input|page)")
  private fun owned(file: File) = file.absoluteFile.parentFile == directory.absoluteFile && pattern.matches(file.name)

  fun newFile(extension: String): File {
    require(extension in listOf("input", "page") && directory.isDirectory && directory.canRead() && directory.canWrite())
    return File(directory, "${UUID.randomUUID()}.$extension").also { require(inspect(it) == Status.MISSING) }
  }

  fun remove(file: File?): Boolean {
    if (file == null) return true
    if (!owned(file)) return false
    return try {
      if (!directory.isDirectory || !directory.canRead() || !directory.canWrite()) false
      else when (inspect(file)) {
        Status.MISSING -> true
        Status.FILE -> { delete(file); inspect(file) == Status.MISSING }
        else -> false
      }
    } catch (_: Throwable) { false }
  }

  fun cleanup(): Boolean = try {
    if (!directory.exists() && !directory.mkdirs()) false
    else if (!directory.isDirectory || !directory.canRead() || !directory.canWrite()) false
    else {
      val files = directory.listFiles()
      if (files == null) false
      else {
        var clean = true
        for (file in files) if (owned(file) && !remove(file)) clean = false
        clean
      }
    }
  } catch (_: Throwable) { false }
}
