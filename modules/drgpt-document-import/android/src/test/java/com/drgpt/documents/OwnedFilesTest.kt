package com.drgpt.documents

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.attribute.BasicFileAttributes

class OwnedFilesTest {
  private fun inspect(file: File): OwnedFiles.Status = try {
    val value = Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
    if (value.isDirectory) OwnedFiles.Status.DIRECTORY else OwnedFiles.Status.FILE
  } catch (_: NoSuchFileException) { OwnedFiles.Status.MISSING }
    catch (_: Throwable) { OwnedFiles.Status.UNKNOWN }
  private fun owned(root: File, delete: (File) -> Boolean = { it.delete() }) = OwnedFiles(root, ::inspect, delete)
  private fun scenario(work: (File) -> Unit) {
    val directory = Files.createTempDirectory("drgpt-owned-files-").toFile()
    try { work(directory) }
    finally {
      val target = directory.canonicalFile
      val temporaryRoot = File(requireNotNull(System.getProperty("java.io.tmpdir"))).canonicalFile
      require(target.parentFile == temporaryRoot && target.name.startsWith("drgpt-owned-files-"))
      target.walkBottomUp().forEach { it.delete() }
    }
  }
  @Test fun startupCleanupRemovesOnlyDirectOwnedNames() = scenario { root ->
    val files = owned(root)
    val input = files.newFile("input").apply { writeText("fictional") }
    val page = files.newFile("page").apply { writeText("pixels") }
    val other = File(root, "keep.txt").apply { writeText("unrelated") }
    val nested = File(root, "other").apply { mkdir() }
    val child = File(nested, input.name).apply { writeText("unrelated") }
    assertTrue(files.cleanup()); assertFalse(input.exists()); assertFalse(page.exists())
    assertTrue(other.exists()); assertTrue(child.exists())
  }
  @Test fun failedDeletionBlocksStartupRatherThanClaimingCleanup() = scenario { root ->
    val input = owned(root).newFile("input").apply { writeText("fictional") }
    val files = owned(root) { false }
    assertFalse(files.cleanup()); assertFalse(files.remove(input)); assertTrue(input.exists())
  }
  @Test fun deleteSuccessIsVerifiedAndMissingFilesAreAlreadyRemoved() = scenario { root ->
    val page = owned(root).newFile("page").apply { writeText("pixels") }
    val dishonest = owned(root) { true }
    assertFalse(dishonest.remove(page)); assertTrue(page.exists())
    assertTrue(owned(root).remove(page)); assertTrue(dishonest.remove(page))
  }
  @Test fun deletionNeverTargetsUnknownNamesOrAnotherDirectory() = scenario { root ->
    val other = File(root, "keep.txt").apply { writeText("unrelated") }
    val nested = File(root, "other").apply { mkdir() }
    val outside = File(nested, "00000000-0000-0000-0000-000000000000.input").apply { writeText("unrelated") }
    var attempts = 0
    val files = owned(root) { attempts++; it.delete() }
    assertFalse(files.remove(other)); assertFalse(files.remove(outside)); assertEquals(0, attempts)
    assertTrue(other.exists()); assertTrue(outside.exists())
  }
  @Test fun directoriesWithOwnedNamesAreNeverDeletedRecursively() = scenario { root ->
    val directory = File(root, "00000000-0000-0000-0000-000000000000.page").apply { mkdir() }
    val child = File(directory, "keep.txt").apply { writeText("unrelated") }
    assertFalse(owned(root).cleanup()); assertTrue(child.exists())
  }
  @Test fun anUnknownStatResultIsNotInterpretedAsAbsence() = scenario { root ->
    val input = owned(root).newFile("input").apply { writeText("fictional") }
    var attempts = 0
    val files = OwnedFiles(root, { OwnedFiles.Status.UNKNOWN }, { attempts++; it.delete() })
    assertFalse(files.remove(input)); assertFalse(files.cleanup()); assertEquals(0, attempts)
    assertTrue(input.exists())
  }
}
