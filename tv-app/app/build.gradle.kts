plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.servitecbaq.kioskcast"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.servitecbaq.kioskcast"
        minSdk = 26
        targetSdk = 34
        versionCode = 21
        versionName = "2.17"
    }

    // Firma de la casa: el debug.keystore que está en las dos PCs desde el 2026-11-03, el mismo
    // que firman los debug. Con él una release se instala ENCIMA de la APK que ya tienen las TVs;
    // con cualquier otra clave habría que desinstalar cada pantalla y volver a enlazarla. Quien
    // forkee el repo sin ese archivo saca una release sin firmar, que es lo que le toca.
    val llaveDeCasa = file("${System.getProperty("user.home")}/.android/debug.keystore")
    val firmaDeCasa = if (llaveDeCasa.exists()) signingConfigs.create("casa") {
        storeFile = llaveDeCasa
        storePassword = "android"
        keyAlias = "androiddebugkey"
        keyPassword = "android"
    } else null

    buildTypes {
        release {
            isMinifyEnabled = false
            firmaDeCasa?.let { signingConfig = it }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.media3:media3-exoplayer:1.4.1")
    implementation("androidx.media3:media3-ui:1.4.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
}
