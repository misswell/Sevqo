"""Resumable EmbeddingGemma 2 fetcher — the behaviour the Rust model manager mirrors.

Writes a plain directory (not the HF hub cache layout) so loading is just
`SentenceTransformer(dir)` on every platform, with no symlinks.
Range-resumes into `.part`, rotates endpoints, backs off on throttling.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import time
import urllib.request

REPO = "google/embeddinggemma-2"
MODEL_REVISION = "f9972ac22e696a105c482202646979e33e4b5a1e"
ENDPOINTS = ["https://hf-mirror.com", "https://huggingface.co"]
FILES = [
    ("1_Pooling/config.json", 90, "8759bdf7c77efc7df7723f64856a593c8943b71ee38baf2a88771fbaf78438f9"),
    ("2_Normalize/config.json", 97, "cdb09dfca347a56aa2d691744e38d5ad3c7cbc2834e7181272b9a15328b82524"),
    ("README.md", 22234, "2c058c304c68221f1de80979594036eff3972b2bce686bb7b0f43621a6b0b011"),
    ("chat_template.jinja", 1016, "4b852efc0b9960283e735363331e6f325b33bc74bdbaa076f595bc4e9b94d85e"),
    ("config.json", 4455, "b8f1e9931b57fbc054acdb445c41765d55b0074c58d145fa82839941ad1b5bb3"),
    (
        "config_sentence_transformers.json",
        1565,
        "031e56a498d33c349ab489a21885bcfe25b4fcba841149dc99e1e90d4a7c28f5",
    ),
    ("modules.json", 413, "3d02572a0455b832de67fb8e63a54981bc7e8b46e337c95e917bd8122a533bfd"),
    ("preprocessor_config.json", 511, "ea2ae257e901064abdd98dceb19f2b0da06af600bed15e0f99f5c85c37ee9d78"),
    ("processor_config.json", 1788, "168f6a08522f3ce5dea596d94d003af2fd691742d4f41fe1f9d8cce76bfbf69c"),
    ("sentence_bert_config.json", 747, "b1bcd9f2dce3ae863b359e87d0710b5dbc3314a59ecb4e2f97c7778fc8e4b228"),
    ("tokenizer_config.json", 1599, "17bd5d6e9364ca49a534e1502076593317c298d4a663623091ed45388f004874"),
    ("tokenizer.model", 4689013, "e594c8a90eb08d8bda498ff4747977dc827ae0c3c56b5c0d41a605a22d02ef03"),
    ("tokenizer.json", 32170510, "4d777ef5bdc1aa36227abdfb77c3e49e7b9c892d16e1b6bda41c393504828be4"),
    ("model.safetensors", 1488915288, "197a32965d4b1105faf060417baa899e193fb73cd401f42ec9295234d5553d79"),
]


def default_out() -> str:
    """权重必须落在 App 真正读取的目录，否则下完 1.49 GB 应用还是说「未就绪」。

    和 Rust 侧 Paths::resolve 同一套规则：SEVQO_MODEL_HOME 优先，否则系统缓存目录下的 Sevqo。
    """
    home = os.environ.get("SEVQO_MODEL_HOME")
    if home:
        return home
    if sys.platform == "darwin":
        cache = os.path.expanduser("~/Library/Caches")
    else:
        cache = os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache")
    return os.path.join(cache, "Sevqo", "models", "google", "embeddinggemma-2")


OUT = sys.argv[1] if len(sys.argv) > 1 else default_out()
UA = "Sevqo/0.1 (local search; +https://localhost)"
DEADLINE = float(os.environ.get("FETCH_DEADLINE_S", "0")) or None
MAX_ATTEMPTS = 59


def open_url(url: str, start: int, timeout: float):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Range": f"bytes={start}-"})
    return urllib.request.urlopen(req, timeout=timeout)


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def valid_file(path: str, size: int, expected_sha: str) -> bool:
    try:
        return os.path.getsize(path) == size and sha256_file(path).lower() == expected_sha.lower()
    except OSError:
        return False


def record_checksum(final: str, path: str, size: int, digest: str) -> None:
    try:
        with open(final + ".sha256.json", "w", encoding="utf-8") as f:
            json.dump({"path": path, "size": size, "sha256": digest}, f)
    except OSError:
        pass


def commit_verified(
    part: str,
    final: str,
    path: str,
    size: int,
    expected_sha: str,
    actual=None,
) -> str:
    digest = actual if actual is not None else sha256_file(part)
    if digest.lower() != expected_sha.lower():
        try:
            os.remove(part)
        except FileNotFoundError:
            pass
        raise OSError(f"SHA256 mismatch: expected {expected_sha}, got {digest}")
    os.replace(part, final)
    record_checksum(final, path, size, digest)
    return digest


def parse_content_range(value: str):
    match = re.fullmatch(r"bytes\s+(\d+)-(\d+)/(\d+)", (value or "").strip(), re.I)
    if not match:
        raise OSError(f"bad Content-Range: {value!r}")
    return tuple(int(group) for group in match.groups())


def response_status(response) -> int:
    status = getattr(response, "status", None)
    return status if status is not None else response.getcode()


def pull(path: str, size: int, expected_sha: str) -> bool:
    os.makedirs(os.path.join(OUT, os.path.dirname(path)), exist_ok=True)
    final = os.path.join(OUT, path)
    part = final + ".part"
    if valid_file(final, size, expected_sha):
        if os.path.exists(part):
            try:
                os.remove(part)
            except OSError:
                pass
        print(f"  have  {path}", flush=True)
        return True
    for attempt in range(1, MAX_ATTEMPTS + 1):
        ep = ENDPOINTS[(attempt - 1) % len(ENDPOINTS)]
        url = f"{ep}/{REPO}/resolve/{MODEL_REVISION}/{path}?download=true"
        try:
            start = os.path.getsize(part) if os.path.exists(part) else 0
            if start > size:
                os.remove(part)
                start = 0
            if start == size:
                digest = commit_verified(part, final, path, size, expected_sha)
                print(f"  done  {path} sha256={digest[:16]}…", flush=True)
                return True
            r = None
            try:
                r = open_url(url, start, 60)
                status = response_status(r)
                if status == 200 and start > 0:
                    # Endpoint ignored Range: restart from byte zero instead of appending.
                    r.close()
                    r = None
                    start = 0
                    r = open_url(url, 0, 60)
                    status = response_status(r)
                if status == 206:
                    headers = getattr(r, "headers", {}) or {}
                    raw_range = headers.get("Content-Range") or headers.get("content-range")
                    first, last, total = parse_content_range(raw_range)
                    if first != start or total != size or last < first or last >= size:
                        raise OSError(f"bad Content-Range {raw_range!r} for {start}/{size}")
                    limit = last + 1
                elif status == 200:
                    limit = size
                else:
                    raise OSError(f"http {status}")
                h = hashlib.sha256()
                if start:
                    with open(part, "rb") as existing:
                        for blk in iter(lambda: existing.read(1 << 20), b""):
                            h.update(blk)
                got = start
                with open(part, "ab" if start else "wb") as out:
                    last_report = time.time()
                    while got < limit:
                        blk = r.read(min(1 << 16, limit - got))
                        if not blk:
                            break
                        out.write(blk)
                        h.update(blk)
                        got += len(blk)
                        if time.time() - last_report > 20:
                            pct = 100.0 * got / size
                            print(f"  ...   {path} {got/1e6:.0f}/{size/1e6:.0f} MB {pct:.1f}%", flush=True)
                            last_report = time.time()
                if got != limit or got != size:
                    raise OSError(f"truncated at {got}/{size}")
                digest = commit_verified(part, final, path, size, expected_sha, h.hexdigest())
            finally:
                if r is not None:
                    r.close()
            print(f"  done  {path} sha256={digest[:16]}…", flush=True)
            return True
        except Exception as exc:
            current = os.path.getsize(part) if os.path.exists(part) else 0
            if attempt >= MAX_ATTEMPTS:
                print(f"  failed {path}: {type(exc).__name__} {exc}", flush=True)
                break
            wait = min(90, 5 * attempt)
            print(
                f"  retry {path} (attempt {attempt}, at {current/1e6:.0f}MB): "
                f"{type(exc).__name__} {exc} -> sleep {wait}s",
                flush=True,
            )
            if DEADLINE and time.time() > DEADLINE:
                return False
            time.sleep(wait)
            if DEADLINE and time.time() > DEADLINE:
                return False
    return False


def main() -> int:
    os.makedirs(OUT, exist_ok=True)
    failed = []
    for path, size, expected_sha in sorted(FILES, key=lambda x: x[1]):
        if not pull(path, size, expected_sha):
            failed.append(path)
    if failed:
        print(f"FAILED: {failed}", flush=True)
        return 1
    print(f"COMPLETE at {OUT}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
