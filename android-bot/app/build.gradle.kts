plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.ciscotech.botwhatsapp"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.ciscotech.botwhatsapp"
        // minSdk 28: Notification.EXTRA_IS_GROUP_CONVERSATION existe desde Android 9.
        minSdk = 28
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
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
}
