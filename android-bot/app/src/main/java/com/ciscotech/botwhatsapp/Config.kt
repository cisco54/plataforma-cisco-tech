package com.ciscotech.botwhatsapp

import android.content.Context

// Ajustes guardados en el teléfono (SharedPreferences privadas de la app).
class Config(context: Context) {
    private val prefs = context.getSharedPreferences("bot", Context.MODE_PRIVATE)

    var url: String
        get() = prefs.getString("url", "") ?: ""
        set(valor) = prefs.edit().putString("url", valor).apply()

    var token: String
        get() = prefs.getString("token", "") ?: ""
        set(valor) = prefs.edit().putString("token", valor).apply()

    var agente: String
        get() = prefs.getString("agente", "") ?: ""
        set(valor) = prefs.edit().putString("agente", valor).apply()

    var activo: Boolean
        get() = prefs.getBoolean("activo", false)
        set(valor) = prefs.edit().putBoolean("activo", valor).apply()

    fun listo(): Boolean =
        url.startsWith("https://") && token.length >= 24 && agente.isNotBlank()
}
