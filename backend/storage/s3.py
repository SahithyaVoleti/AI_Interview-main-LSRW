"""
Object storage: S3 in production, local filesystem fallback when S3_BUCKET is unset.
"""
from __future__ import annotations

import logging
import os
from typing import Optional, Tuple

log = logging.getLogger("storage.s3")

_s3_client = None


def is_s3_enabled() -> bool:
    return bool((os.environ.get("S3_BUCKET") or "").strip())


def _bucket() -> str:
    return (os.environ.get("S3_BUCKET") or "").strip()


def _region() -> str:
    return (os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION") or "ap-south-1").strip()


def _client():
    global _s3_client
    if _s3_client is None:
        import boto3
        _s3_client = boto3.client("s3", region_name=_region())
    return _s3_client

def upload_bytes(key: str, data: bytes, content_type: str = "application/octet-stream") -> str:
    key = key.lstrip("/")
    if not is_s3_enabled():
        local_root = os.environ.get("LOCAL_STORAGE_ROOT") or os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "uploads"
        )
        dest = os.path.join(local_root, key.replace("/", os.sep))
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, "wb") as f:
            f.write(data)
        return key
    _client().put_object(Bucket=_bucket(), Key=key, Body=data, ContentType=content_type)
    return key


def upload_file_path(local_path: str, key: str, content_type: str = "application/octet-stream") -> str:
    key = key.lstrip("/")
    if not is_s3_enabled():
        return local_path
    with open(local_path, "rb") as f:
        _client().put_object(Bucket=_bucket(), Key=key, Body=f.read(), ContentType=content_type)
    return key


def presigned_get_url(key: str, expires: int = 3600) -> Optional[str]:
    if not key:
        return None
    if not is_s3_enabled():
        if os.path.isfile(key):
            return None
        local_root = os.environ.get("LOCAL_STORAGE_ROOT") or os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "uploads"
        )
        local_path = os.path.join(local_root, key.replace("/", os.sep))
        if os.path.isfile(local_path):
            return None
        return None
    try:
        return _client().generate_presigned_url(
            "get_object",
            Params={"Bucket": _bucket(), "Key": key.lstrip("/")},
            ExpiresIn=expires,
        )
    except Exception as ex:
        log.warning("presigned_get_url failed for %s: %s", key, ex)
        return None


def resolve_local_path(stored: str) -> Optional[str]:
    """Return a readable local path for stored reference (S3 key or legacy path)."""
    if not stored:
        return None
    if os.path.isfile(stored):
        return stored
    if is_s3_enabled():
        import tempfile

        url = presigned_get_url(stored)
        if not url:
            return None
        import requests

        resp = requests.get(url, timeout=60)
        resp.raise_for_status()
        suffix = os.path.splitext(stored)[1] or ".bin"
        fd, tmp = tempfile.mkstemp(suffix=suffix)
        os.close(fd)
        with open(tmp, "wb") as f:
            f.write(resp.content)
        return tmp
    local_root = os.environ.get("LOCAL_STORAGE_ROOT") or os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "uploads"
    )
    candidate = os.path.join(local_root, stored.replace("/", os.sep))
    if os.path.isfile(candidate):
        return candidate
    return None


def resolve_download_response(stored: str, download_name: str | None = None):
    """Flask response: redirect to presigned URL or send local file."""
    from flask import jsonify, redirect, send_file

    if not stored:
        return jsonify({"status": "error", "message": "File not found"}), 404

    if is_s3_enabled() and not os.path.isfile(stored):
        url = presigned_get_url(stored)
        if url:
            return jsonify({"status": "success", "url": url, "download_name": download_name})
        return jsonify({"status": "error", "message": "File not found in storage"}), 404

    path = stored if os.path.isfile(stored) else resolve_local_path(stored)
    if path and os.path.isfile(path):
        return send_file(path, as_attachment=True, download_name=download_name)
    return jsonify({"status": "error", "message": "File missing on server"}), 404


def delete_object(key: str) -> None:
    if not key:
        return
    if is_s3_enabled() and not os.path.isfile(key):
        try:
            _client().delete_object(Bucket=_bucket(), Key=key.lstrip("/"))
        except Exception as ex:
            log.warning("delete_object failed for %s: %s", key, ex)
        return
    path = key if os.path.isfile(key) else resolve_local_path(key)
    if path and os.path.isfile(path):
        try:
            os.remove(path)
        except OSError as ex:
            log.debug("local delete skipped: %s", ex)
