package com.cotton1216.agenthub.probe

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Android Keystore AES-256-GCM 加密 API Key：明文绝不写 SQLite 或日志。 */
class ProbeCrypto {
    @Synchronized
    fun encrypt(plain: String): String {
        if (plain.isEmpty()) return ""
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val data = Base64.encodeToString(cipher.doFinal(plain.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
        val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        return "v1:$iv:$data"
    }

    @Synchronized
    fun decrypt(token: String): String {
        if (token.isEmpty() || !token.startsWith("v1:")) return ""
        return try {
            val parts = token.substring(3).split(':')
            if (parts.size != 2) return ""
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val data = Base64.decode(parts[1], Base64.NO_WRAP)
            val key = loadKey() ?: return ""
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            String(cipher.doFinal(data), Charsets.UTF_8)
        } catch (_: Exception) { "" }
    }

    private fun loadKey(): SecretKey? = try {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        ks.getKey("agenthub_model_probe_key", null) as? SecretKey
    } catch (_: Exception) { null }

    private fun getOrCreateKey(): SecretKey {
        loadKey()?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder("agenthub_model_probe_key", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }
}

/** 模型探测本地存储：API 配置与最近一次可用性校验缓存。 */
class ProbeDatabase(context: Context) : SQLiteOpenHelper(context.applicationContext, "agenthub_model_probe.db", null, 1) {
    private val crypto = ProbeCrypto()

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE probe_config(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                base_url TEXT NOT NULL,
                api_key_enc TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL
            )"""
        )
        db.execSQL(
            """CREATE TABLE model_check(
                config_id INTEGER NOT NULL,
                model_id TEXT NOT NULL,
                status TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                latency_ms INTEGER NOT NULL DEFAULT 0,
                checked_at INTEGER NOT NULL,
                PRIMARY KEY(config_id, model_id)
            )"""
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    fun listConfigs(): List<ProbeConfig> {
        val out = ArrayList<ProbeConfig>()
        readableDatabase.rawQuery("SELECT id,name,base_url,api_key_enc FROM probe_config ORDER BY id DESC", null).use { c ->
            while (c.moveToNext()) {
                out.add(ProbeConfig(c.getLong(0), c.getString(1), c.getString(2), c.getString(3).isNotEmpty(), ""))
            }
        }
        return out
    }

    fun loadConfigWithKey(id: Long): ProbeConfig? {
        readableDatabase.rawQuery("SELECT id,name,base_url,api_key_enc FROM probe_config WHERE id=? LIMIT 1", arrayOf(id.toString())).use { c ->
            if (c.moveToFirst()) {
                val enc = c.getString(3)
                return ProbeConfig(c.getLong(0), c.getString(1), c.getString(2), enc.isNotEmpty(), crypto.decrypt(enc))
            }
        }
        return null
    }

    fun saveConfig(id: Long, name: String, baseUrl: String, apiKey: String, keepExistingKey: Boolean): Long {
        val db = writableDatabase
        val values = ContentValues().apply {
            put("name", name.trim().ifEmpty { baseUrl.trim() })
            put("base_url", ProbeProtocol.normalizeBaseUrl(baseUrl))
            if (!keepExistingKey) put("api_key_enc", crypto.encrypt(apiKey.trim()))
            put("created_at", System.currentTimeMillis())
        }
        return if (id > 0L) {
            db.update("probe_config", values, "id=?", arrayOf(id.toString()))
            id
        } else {
            db.insert("probe_config", null, values)
        }
    }

    fun deleteConfig(id: Long) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("probe_config", "id=?", arrayOf(id.toString()))
            db.delete("model_check", "config_id=?", arrayOf(id.toString()))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun saveCheckResult(configId: Long, modelId: String, outcome: CheckOutcome) {
        val values = ContentValues().apply {
            put("config_id", configId)
            put("model_id", modelId)
            put("status", outcome.status.name)
            put("detail", outcome.detail.take(240))
            put("latency_ms", outcome.latencyMs)
            put("checked_at", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict("model_check", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun loadCheckResults(configId: Long): MutableMap<String, ModelCheckRecord> {
        val out = HashMap<String, ModelCheckRecord>()
        readableDatabase.rawQuery(
            "SELECT model_id,status,detail,latency_ms,checked_at FROM model_check WHERE config_id=?",
            arrayOf(configId.toString())
        ).use { c ->
            while (c.moveToNext()) {
                val st = try { CheckStatus.valueOf(c.getString(1)) } catch (_: Exception) { CheckStatus.UNKNOWN }
                out[c.getString(0)] = ModelCheckRecord(c.getString(0), st, c.getString(2), c.getLong(3), c.getLong(4))
            }
        }
        return out
    }

    /** 返回本机已实测「可用」的全部模型名（跨配置聚合），供会话模型选择器快速选用。 */
    fun availableModelIds(): List<String> {
        val set = LinkedHashSet<String>()
        readableDatabase.rawQuery("SELECT DISTINCT model_id FROM model_check WHERE status=? ORDER BY model_id", arrayOf(CheckStatus.AVAILABLE.name)).use { c ->
            while (c.moveToNext()) set.add(c.getString(0))
        }
        return set.toList()
    }
}
