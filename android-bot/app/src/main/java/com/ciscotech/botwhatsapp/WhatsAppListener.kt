package com.ciscotech.botwhatsapp

import android.app.Notification
import android.app.RemoteInput
import android.content.Intent
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import java.util.concurrent.Executors

// Lee las notificaciones de WhatsApp (chats individuales) y responde con la acción "Responder"
// de la propia notificación. No usa la API de Meta ni WhatsApp Web.
class WhatsAppListener : NotificationListenerService() {

    private val pool = Executors.newSingleThreadExecutor()
    private val vistos = LinkedHashSet<String>()   // evita procesar dos veces la misma notificación
    private val enviados = ArrayDeque<String>()    // respuestas nuestras recientes: no responder a ellas

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val cfg = Config(this)
        if (!cfg.activo || !cfg.listo()) return
        if (sbn.packageName !in PAQUETES) return

        val n = sbn.notification
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        val extras = n.extras
        // Solo chats individuales: en grupos el bot no responde.
        if (extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION, false)) return

        val contacto = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val texto = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()
        if (contacto.isBlank() || texto.isBlank()) return

        synchronized(enviados) { if (texto in enviados) return }
        val clave = sbn.key + "|" + texto
        synchronized(vistos) {
            if (!vistos.add(clave)) return
            if (vistos.size > 500) vistos.clear()
        }

        val accion = n.actions?.firstOrNull { !it.remoteInputs.isNullOrEmpty() } ?: return

        pool.execute {
            try {
                val r = ApiClient.responder(cfg, contacto, texto)
                if (r.respuesta.isNotBlank()) enviar(accion, r.respuesta)
            } catch (e: Exception) {
                // Si falla, el cliente no recibe respuesta automática; queda registrado en logcat.
                Log.w(ETIQUETA, "no se pudo responder: ${e.message}")
            }
        }
    }

    private fun enviar(accion: Notification.Action, respuesta: String) {
        val entradas = accion.remoteInputs
        val datos = Bundle()
        for (entrada in entradas) datos.putCharSequence(entrada.resultKey, respuesta)
        val intent = Intent()
        RemoteInput.addResultsToIntent(entradas, intent, datos)
        accion.actionIntent.send(this, 0, intent)
        synchronized(enviados) {
            enviados.addLast(respuesta)
            if (enviados.size > 50) enviados.removeFirst()
        }
    }

    companion object {
        private val PAQUETES = setOf("com.whatsapp", "com.whatsapp.w4b")
        private const val ETIQUETA = "BotWA"
    }
}
