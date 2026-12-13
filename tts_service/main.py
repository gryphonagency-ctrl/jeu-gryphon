import os
import logging
import subprocess
import tempfile
import threading
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse
import imageio_ffmpeg
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool
from TTS.api import TTS

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
logger = logging.getLogger("gryphon.xtts")
DATA_DIR = Path("/var/data")
SPEAKER_FILE = DATA_DIR / "voice-reference.wav"
MAX_AUDIO_BYTES = 10 * 1024 * 1024
MAX_TEXT_LENGTH = 300
model = None
model_lock = threading.Lock()


def authorize(authorization: str | None) -> None:
    expected = os.environ.get("XTTS_SERVICE_TOKEN", "")
    if not expected or authorization != f"Bearer {expected}":
        raise HTTPException(status_code=401, detail="Authentification requise.")


def load_model():
    global model
    if model is None:
        model = TTS("tts_models/multilingual/multi-dataset/xtts_v2", gpu=False)
    return model


@app.get("/health")
def health():
    return {"status": "ok", "modelLoaded": model is not None, "speakerAvailable": SPEAKER_FILE.is_file()}


@app.get("/speaker")
def speaker_status(authorization: str | None = Header(default=None)):
    authorize(authorization)
    return {"available": SPEAKER_FILE.is_file()}


@app.put("/speaker")
async def upload_speaker(
    request: Request,
    authorization: str | None = Header(default=None),
):
    authorize(authorization)
    chunks = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_AUDIO_BYTES:
            raise HTTPException(status_code=413, detail="Le fichier doit contenir au plus 10 Mo.")
        chunks.append(chunk)
    audio = b"".join(chunks)
    if not audio or len(audio) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Le fichier doit contenir au plus 10 Mo.")
    if not (audio.startswith(b"ID3") or (len(audio) >= 2 and audio[0] == 0xFF and audio[1] & 0xE0 == 0xE0)):
        raise HTTPException(status_code=400, detail="Le fichier de référence doit être un MP3 valide.")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DATA_DIR) as temporary_dir:
        source = Path(temporary_dir) / "reference.mp3"
        converted = Path(temporary_dir) / "reference.wav"
        source.write_bytes(audio)
        try:
            subprocess.run(
                [
                    imageio_ffmpeg.get_ffmpeg_exe(),
                    "-y",
                    "-i",
                    str(source),
                    "-ar",
                    "24000",
                    "-ac",
                    "1",
                    str(converted),
                ],
                check=True,
                capture_output=True,
                timeout=30,
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise HTTPException(status_code=400, detail="Impossible de décoder le MP3 envoyé.") from error
        converted.replace(SPEAKER_FILE)
    return {"available": True}


def synthesize(text: str, destination: str) -> None:
    with model_lock:
        tts = load_model()
        tts.tts_to_file(
            text=text,
            speaker_wav=str(SPEAKER_FILE),
            language="fr",
            file_path=destination,
        )


@app.post("/synthesize")
async def synthesize_speech(
    request: Request,
    authorization: str | None = Header(default=None),
):
    authorize(authorization)
    if not SPEAKER_FILE.is_file():
        raise HTTPException(status_code=503, detail="Le fichier de référence vocal n’a pas encore été chargé.")
    try:
        payload = await request.json()
    except ValueError as error:
        raise HTTPException(status_code=400, detail="Le corps de la requête doit être un JSON valide.") from error
    text = payload.get("text") if isinstance(payload, dict) else None
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT_LENGTH:
        raise HTTPException(status_code=400, detail=f"Le texte doit contenir de 1 à {MAX_TEXT_LENGTH} caractères.")

    temporary = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    temporary.close()
    try:
        await run_in_threadpool(synthesize, text.strip(), temporary.name)
        return FileResponse(
            temporary.name,
            media_type="audio/wav",
            filename="speech.wav",
            background=BackgroundTask(Path(temporary.name).unlink, missing_ok=True),
        )
    except Exception as error:
        logger.exception("Échec de la synthèse XTTS.")
        Path(temporary.name).unlink(missing_ok=True)
        raise HTTPException(status_code=502, detail="Échec de la synthèse XTTS.") from error
