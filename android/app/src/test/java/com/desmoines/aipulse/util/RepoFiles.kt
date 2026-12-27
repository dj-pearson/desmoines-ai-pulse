package com.desmoines.aipulse.util

import java.io.File

/** Files outside the module that a test compares with. Each is declared as a Test input in build.gradle.kts. */
object RepoFiles {
    private val root: File = generateSequence(File("").absoluteFile) { it.parentFile }
        .first { File(it, "src/lib/policyVersions.ts").exists() }

    fun read(path: String): String = File(root, path).readText()
}
