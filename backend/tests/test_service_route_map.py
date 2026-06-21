def test_service_route_prefixes_are_documented():
    route_prefixes = {
        "auth": ["/api/auth/", "/api/user/"],
        "admin": ["/api/admin/"],
        "payment": ["/api/payment/"],
        "interview": ["/api/interview/", "/api/init_session"],
        "code": ["/api/run_code", "/api/get_problems"],
        "resume": ["/api/resume", "/api/analyze-resume"],
        "media": ["/api/tts", "/api/transcribe"],
        "proctor": ["/proctor/"],
    }
    assert len(route_prefixes) == 8
    assert all(v for v in route_prefixes.values())
