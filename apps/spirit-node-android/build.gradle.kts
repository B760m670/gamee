plugins {
    id("com.android.application") version "8.6.1"
    id("org.jetbrains.kotlin.android") version "2.0.21"
}

val bindings = file("../mobile/ios/modules/spiritchat-crypto-core/android/generated")
android {
    namespace = "org.spirit.node"
    compileSdk = 35
    defaultConfig {
        applicationId = "org.spirit.node.preview"
        minSdk = 26
        targetSdk = 35
        versionCode = 4
        versionName = "0.4-preview"
        ndk { abiFilters += setOf("arm64-v8a", "x86_64") }
    }
    sourceSets["main"].java.srcDir(bindings.resolve("java"))
    sourceSets["main"].java.srcDir(bindings.resolve("../src/main/java/org/spirit/lan"))
    sourceSets["main"].jniLibs.srcDir(bindings.resolve("jniLibs"))
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation("androidx.core:core:1.15.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    implementation("com.google.zxing:core:3.5.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("net.java.dev.jna:jna:5.18.1@aar")
}
