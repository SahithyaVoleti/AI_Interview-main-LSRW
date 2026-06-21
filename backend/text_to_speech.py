import os
import platform
import uuid
import subprocess
import threading
from datetime import datetime

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
_tts_lock = threading.Lock()

# Deep, authoritative male voice (edge-tts). Override via TTS_VOICE / TTS_RATE env.
DEFAULT_TTS_VOICE = "en-US-BrianNeural"
DEFAULT_TTS_RATE = "-10%"
DEFAULT_TTS_VOLUME = "+8%"
DEFAULT_TTS_PITCH = "-4Hz"


def _tts_voice() -> str:
    return (os.environ.get("TTS_VOICE") or DEFAULT_TTS_VOICE).strip()


def _tts_rate() -> str:
    return (os.environ.get("TTS_RATE") or DEFAULT_TTS_RATE).strip()


def _tts_volume() -> str:
    return (os.environ.get("TTS_VOLUME") or DEFAULT_TTS_VOLUME).strip()


def _tts_pitch() -> str:
    return (os.environ.get("TTS_PITCH") or DEFAULT_TTS_PITCH).strip()


def _store_tts_cache(text, filepath_mp3):
    import redis_cache

    redis_cache.set_tts_path_cached(text, filepath_mp3)
    return filepath_mp3

def generate_speech(text, output_dir=None):
    """
    Converts text to speech. Prioritizes Male voice via pyttsx3 (User Request).
    """
    text = (text or "").strip()
    if not text:
        return None

    with _tts_lock:
        return _generate_speech_unlocked(text, output_dir)


def _generate_speech_unlocked(text, output_dir=None):
    import redis_cache

    cached_path = redis_cache.get_tts_path_cached(text)
    if cached_path:
        print(f"✅ Audio OK (redis cache): {cached_path}")
        return cached_path

    if output_dir is None:
        output_dir = os.path.join(CURRENT_DIR, "static", "audio")
    output_dir = os.path.abspath(output_dir)
    os.makedirs(output_dir, exist_ok=True)
    
    unique_id = uuid.uuid4().hex
    filepath_mp3 = os.path.join(output_dir, f"speech_{unique_id}.mp3")
    
    print(f"🔊 generating audio for: {text[:40]}...")

    # 1. pyttsx3 only on Windows (SAPI). Linux/Docker uses edge-tts below.
    if platform.system() == "Windows":
        try:
            import sys
            import imageio_ffmpeg
            temp_wav = os.path.join(output_dir, f"temp_{unique_id}.wav")
            script = r"""
import pyttsx3, sys
try:
    text_arg = sys.argv[-2]
    path_arg = sys.argv[-1]
    engine = pyttsx3.init()
    voices = engine.getProperty('voices')
    selected_voice = voices[0].id
    for v in voices:
        v_name = v.name.lower()
        if 'david' in v_name or 'james' in v_name or 'male' in v_name or 'guy' in v_name:
            selected_voice = v.id
            break
        if 'female' not in v_name and 'zira' not in v_name and 'samantha' not in v_name:
            selected_voice = v.id
    engine.setProperty('voice', selected_voice)
    engine.setProperty('rate', 145)
    engine.save_to_file(text_arg, path_arg)
    engine.runAndWait()
except Exception:
    sys.exit(1)
"""
            subprocess.run(
                [sys.executable, "-c", script, text, temp_wav],
                timeout=15,
                capture_output=True,
            )
            if os.path.exists(temp_wav) and os.path.getsize(temp_wav) > 100:
                ffmpeg_path = imageio_ffmpeg.get_ffmpeg_exe()
                cmd = [ffmpeg_path, "-y", "-i", temp_wav, "-ac", "1", "-b:a", "128k", filepath_mp3]
                subprocess.run(cmd, capture_output=True, check=False)
                try:
                    os.remove(temp_wav)
                except OSError:
                    pass
                if os.path.exists(filepath_mp3) and os.path.getsize(filepath_mp3) > 100:
                    print(f"✅ Audio OK (pyttsx3 Male): {filepath_mp3}")
                    return _store_tts_cache(text, filepath_mp3)
        except Exception as e:
            print(f"⚠️ pyttsx3 failed: {e}")

    # 2. edge-tts (primary on Linux/Docker — always uses requested text)
    try:
        import asyncio
        import edge_tts
        
        MALE_VOICE = _tts_voice()
        TTS_RATE = _tts_rate()
        TTS_VOLUME = _tts_volume()
        TTS_PITCH = _tts_pitch()
        
        async def generate_edge_tts():
            communicate = edge_tts.Communicate(
                text,
                MALE_VOICE,
                rate=TTS_RATE,
                volume=TTS_VOLUME,
                pitch=TTS_PITCH,
            )
            await communicate.save(filepath_mp3)
            
        asyncio.run(generate_edge_tts())
        
        if os.path.exists(filepath_mp3) and os.path.getsize(filepath_mp3) > 100:
            print(f"✅ Audio OK (edge-tts {MALE_VOICE}): {filepath_mp3}")
            return _store_tts_cache(text, filepath_mp3)
    except Exception as e:
        print(f"⚠️ edge-tts failed: {e}")

    # 3. Last Fallback: gTTS
    try:
        from gtts import gTTS
        tts = gTTS(text=text, lang='en', tld='com')
        tts.save(filepath_mp3)
        if os.path.exists(filepath_mp3) and os.path.getsize(filepath_mp3) > 100:
            print(f"✅ Audio OK (gTTS Fallback): {filepath_mp3}")
            return _store_tts_cache(text, filepath_mp3)
    except Exception as e:
        print(f"❌ Fallback gTTS failed: {e}")

    redis_cache.set_tts_path_cached(text, None)
    return None
