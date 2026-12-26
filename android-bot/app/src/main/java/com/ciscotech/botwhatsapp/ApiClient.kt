package com.ciscotech.botwhatsapp

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class Respuesta(val estado: String, val respuesta: String)

// Llama a la plataforma: POST {url}/api/canales/movil con el token del servidor.
object ApiClient {
    fun responder(cfg: Config, contacto: String, mensaje: String): Respuesta {
        val conexion = URL(cfg.url.trimEnd('/') + "/api/canales/movil").openConnection() as HttpURLConnection
        try {
            conexion.requestMethod = "POST"
            conexion.connectTimeout = 10_000
            conexion.readTimeout = 60_000
            conexion.doOutput = true
            conexion.setRequestProperty("Authorization", "Bearer " + cfg.token)
            conexion.setRequestProperty("Content-Type", "application/json; charset=utf-8")

            val cuerpo = JSONObject()
                .put("agente", cfg.agente)
                .put("contacto", contacto)
                .put("texto", mensaje)
                .toString()
            conexion.outputStream.use { it.write(cuerpo.toByteArray(Charsets.UTF_8)) }

            val codigo = conexion.responseCode
            if (codigo !in 200..299) throw IllegalStateException("la plataforma respondió $codigo")
            val texto = conexion.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            val json = JSONObject(texto)
            return Respuesta(json.optString("estado"), json.optString("respuesta"))
        } finally {
            conexion.disconnect()
        }
    }
}
