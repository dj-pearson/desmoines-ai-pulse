package com.desmoines.aipulse.data.model

import java.io.File

/** A file under supabase/functions/_shared, declared as a test input in build.gradle.kts. */
fun sharedFunctionFile(name: String): File {
    val moduleRoot = generateSequence(File("").absoluteFile) { it.parentFile }
        .first { File(it, "src/main/AndroidManifest.xml").exists() }
    return File(moduleRoot, "../../supabase/functions/_shared/$name").canonicalFile
}
