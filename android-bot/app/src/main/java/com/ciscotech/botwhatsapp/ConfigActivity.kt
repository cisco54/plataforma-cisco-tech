package com.ciscotech.botwhatsapp

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView

// Pantalla de ajustes: URL de la plataforma, token, agente y permiso de notificaciones.
class ConfigActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val cfg = Config(this)

        val url = EditText(this).apply {
            hint = "https://tu-dominio.com"
            setText(cfg.url)
        }
        val token = EditText(this).apply {
            hint = "Token de la plataforma (24 caracteres o más)"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            setText(cfg.token)
        }
        val agente = EditText(this).apply {
            hint = "Slug del agente (ej. ventas)"
            setText(cfg.agente)
        }
        val activo = Switch(this).apply {
            text = "Responder automáticamente"
            isChecked = cfg.activo
        }
        val estado = TextView(this)

        val guardar = Button(this).apply {
            text = "Guardar"
            setOnClickListener {
                val direccion = url.text.toString().trim()
                if (!direccion.startsWith("https://")) {
                    estado.text = "La URL debe empezar con https://"
                    return@setOnClickListener
                }
                cfg.url = direccion
                cfg.token = token.text.toString().trim()
                cfg.agente = agente.text.toString().trim()
                cfg.activo = activo.isChecked
                estado.text = if (cfg.listo()) "Guardado" else "Faltan datos: revisa la URL, el token y el agente"
            }
        }

        val permisos = Button(this).apply {
            text = "Dar permiso de notificaciones"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            }
        }

        val columna = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 48, 48, 48)
            addView(TextView(this@ConfigActivity).apply { text = "Bot WhatsApp" })
            addView(url)
            addView(token)
            addView(agente)
            addView(activo)
            addView(guardar)
            addView(permisos)
            addView(estado)
        }

        setContentView(ScrollView(this).apply {
            addView(columna, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        })
    }
}
