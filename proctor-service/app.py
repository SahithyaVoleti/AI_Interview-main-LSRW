import os
import sys
from flask import Flask, jsonify

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
BACKEND_DIR = os.path.join(ROOT, "backend")
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app_config import apply_cors  # noqa: E402
import database  # noqa: E402
from manager import InterviewManager  # noqa: E402
from proctoring_engine.service import ProctoringService  # noqa: E402
from services.proctor_routes import configure_proctor_blueprint, proctor_bp  # noqa: E402

app = Flask(__name__)
apply_cors(app)
database.init_db(app)
manager = InterviewManager()
proctor_service = ProctoringService()


def _merge_proctor_violations_into_manager():
    for ev in proctor_service.violations:
        if ev not in manager.violations:
            manager.violations.append(ev)


configure_proctor_blueprint(manager, proctor_service, database, _merge_proctor_violations_into_manager)
app.register_blueprint(proctor_bp)


@app.get("/health")
@app.get("/api/health")
def health():
    return jsonify({"status": "ok", "service": "proctor-service"})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "5051")), threaded=True)
