"""One-shot patch: replace legacy /api/tts fallback with edge-tts generate_speech."""
import re
from pathlib import Path

API = Path("/app/api.py")
content = API.read_text(encoding="utf-8")

NEW_ROUTE = '''@app.route('/api/tts', methods=['GET'])
def text_to_speech():
    """Synthesize speech for the given ?text= query (edge-tts → gTTS)."""
    try:
        text = (request.args.get("text") or "").strip()
        if not text:
            return jsonify({"error": "No text provided"}), 400

        from text_to_speech import generate_speech

        audio_path = generate_speech(text)
        if not audio_path or not os.path.isfile(audio_path) or os.path.getsize(audio_path) < 100:
            return jsonify({
                "error": "TTS unavailable",
                "details": "All TTS engines failed for this text.",
            }), 503

        mimetype = "audio/mpeg" if audio_path.lower().endswith(".mp3") else "audio/wav"
        from io import BytesIO

        with open(audio_path, "rb") as audio_file:
            audio_bytes = audio_file.read()
        try:
            os.remove(audio_path)
        except OSError:
            pass

        response = send_file(BytesIO(audio_bytes), mimetype=mimetype, as_attachment=False)
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        return response

    except Exception as e:
        print(f"TTS Error: {e}")
        return jsonify({"error": str(e)}), 500


'''

patched, n = re.subn(
    r"@app\.route\('/api/tts', methods=\['GET'\]\)\ndef text_to_speech\(\):.*?(?=\n@app\.route\('/api/video/)",
    NEW_ROUTE,
    content,
    count=1,
    flags=re.DOTALL,
)
if n != 1:
    raise SystemExit(f"TTS route patch failed (matches={n})")
API.write_text(patched, encoding="utf-8")
print("TTS route patched OK")
