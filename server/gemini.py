"""Cliente mínimo de la API de Gemini (REST, solo biblioteca estándar).

La llave viaja en el encabezado ``x-goog-api-key`` y nunca en la URL, para que no quede en registros.
"""

from __future__ import annotations

import json
import os
import socket
import sys
import threading
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional

API_ROOT = "https://generativelanguage.googleapis.com/v1beta/models"
# Alias que Google mantiene apuntando al modelo estable más reciente de cada familia.
DEFAULT_FAST_MODEL = "gemini-flash-latest"
DEFAULT_PRO_MODEL = "gemini-pro-latest"

# Como mucho dos consultas a la vez: cuidan la memoria del servidor (1 GB) y el gasto.
_SLOTS = threading.BoundedSemaphore(2)


class GeminiError(Exception):
    """Error con un mensaje listo para mostrar en la interfaz y el código HTTP que conviene devolver."""

    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


def api_key() -> str:
    return (os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip()


def enabled() -> bool:
    return bool(api_key())


def model_for(quality: str = "rapido") -> str:
    """'rapido' usa la familia Flash; 'preciso' la familia Pro (más lenta, lee mejor cotas pequeñas)."""
    if quality == "preciso":
        return os.environ.get("GEMINI_PRO_MODEL") or DEFAULT_PRO_MODEL
    return os.environ.get("GEMINI_MODEL") or DEFAULT_FAST_MODEL


def inline_part(mime_type: str, data_b64: str) -> Dict[str, Any]:
    return {"inlineData": {"mimeType": mime_type, "data": data_b64}}


def generate_json(
    parts: List[Dict[str, Any]],
    *,
    model: str,
    schema: Optional[Dict[str, Any]] = None,
    system: Optional[str] = None,
    timeout: float = 120,
    temperature: float = 0.1,
    max_output_tokens: int = 32768,
) -> Dict[str, Any]:
    """Pide a Gemini una respuesta JSON. Devuelve {data, usage, model} o lanza GeminiError."""
    key = api_key()
    if not key:
        raise GeminiError("La IA no está configurada en el servidor.", 503)
    if not _SLOTS.acquire(blocking=False):
        raise GeminiError("Hay otros análisis en curso. Intenta de nuevo en un momento.", 429)
    has_file = any("inlineData" in p for p in parts)
    try:
        config: Dict[str, Any] = {
            "temperature": temperature,
            "responseMimeType": "application/json",
            "maxOutputTokens": max_output_tokens,
        }
        if schema:
            config["responseSchema"] = schema
        payload: Dict[str, Any] = {"contents": [{"role": "user", "parts": parts}], "generationConfig": config}
        if system:
            payload["systemInstruction"] = {"parts": [{"text": system}]}
        req = urllib.request.Request(
            f"{API_ROOT}/{model}:generateContent",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": key},
            method="POST",
        )
        del payload
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                result = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raise GeminiError(_http_message(exc, model, has_file), 502) from None
        except (urllib.error.URLError, socket.timeout, TimeoutError):
            hint = " o con un archivo más ligero" if has_file else ""
            raise GeminiError(f"Gemini no respondió a tiempo. Intenta de nuevo{hint}.", 504) from None
    finally:
        _SLOTS.release()
    return _parse_result(result, has_file)


def _http_message(exc: urllib.error.HTTPError, model: str, has_file: bool) -> str:
    detail = ""
    try:
        detail = (json.loads(exc.read().decode("utf-8")).get("error") or {}).get("message", "")
    except Exception:
        pass
    # El detalle técnico va al registro del servidor (nunca incluye la llave); la interfaz recibe un aviso claro.
    print(f"[gemini] HTTP {exc.code} con {model}: {detail[:300]}", file=sys.stderr)
    if exc.code == 400:
        if has_file:
            return "Gemini no pudo procesar el archivo. Prueba con un PDF, PNG o JPG legible."
        return "Gemini no pudo procesar la consulta."
    if exc.code == 402:
        return "Se terminó el saldo prepagado de Gemini del proyecto de ARCA. Agrega saldo en AI Studio (Facturación) para volver a usar la IA."
    if exc.code in (401, 403):
        return "La llave de Gemini del servidor no tiene permiso. Revisa sus restricciones."
    if exc.code == 404:
        return f"El modelo {model} no está disponible en Gemini."
    if exc.code == 429:
        return "Se alcanzó el límite de uso de Gemini. Intenta más tarde."
    return "Gemini tuvo un error temporal. Intenta de nuevo."


def _parse_result(result: Dict[str, Any], has_file: bool) -> Dict[str, Any]:
    candidates = result.get("candidates") or []
    if not candidates:
        reason = (result.get("promptFeedback") or {}).get("blockReason")
        raise GeminiError("Gemini no devolvió respuesta" + (f" ({reason})." if reason else "."), 502)
    cand = candidates[0]
    finish = cand.get("finishReason") or ""
    text = "".join(
        p.get("text", "") for p in (cand.get("content") or {}).get("parts", []) if not p.get("thought")
    ).strip()
    if not text:
        raise GeminiError(f"Gemini no devolvió texto (motivo: {finish or 'desconocido'}).", 502)
    data = _loads_lenient(text)
    if data is None:
        if finish == "MAX_TOKENS":
            hint = " porque el archivo tiene demasiado contenido. Prueba con menos hojas." if has_file else ". Intenta de nuevo."
            raise GeminiError(f"La respuesta quedó incompleta{hint}", 502)
        raise GeminiError("Gemini devolvió una respuesta que no se pudo leer.", 502)
    usage = result.get("usageMetadata") or {}
    return {
        "data": data,
        "model": result.get("modelVersion") or "",
        "usage": {
            "input": usage.get("promptTokenCount"),
            "output": usage.get("candidatesTokenCount"),
            "thinking": usage.get("thoughtsTokenCount"),
        },
    }


def _loads_lenient(text: str) -> Optional[Any]:
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`").strip()
        if cleaned.lower().startswith("json"):
            cleaned = cleaned[4:]
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        return None
