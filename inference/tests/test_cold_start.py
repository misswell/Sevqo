"""The desktop may send embed as its first request after starting a sidecar."""

from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from sevqo_embed import server
from sevqo_embed.config import BackendConfig


@pytest.mark.parametrize("kind", ["text", "image", "video"])
def test_first_embed_does_not_require_info(monkeypatch, kind):
    service = server.Service(BackendConfig(dim=256))
    model = Mock()
    model.encode.return_value = [[1.0] + [0.0] * 255]

    def load():
        service.backend.model = model

    monkeypatch.setattr(service.backend, "load", load)
    monkeypatch.setattr(server, "load_image", lambda path: object())
    monkeypatch.setattr(server, "sample_video", lambda path, **kw: SimpleNamespace(frames=[object()]))
    item = {"type": kind, "text": "沙滩上的狗", "role": "query", "key": "q", "path": "sample"}
    reply = service.embed([item])
    assert reply["ok"] and not reply["errors"]
    assert reply["vectors"]["q"] == model.encode.return_value[0]
    assert model.encode.call_args.kwargs["prompt_name"] == ("query" if kind == "text" else None)


def test_failed_load_reports_each_key_and_can_retry(monkeypatch):
    service = server.Service(BackendConfig())
    model = Mock()
    model.encode.return_value = [[1.0] + [0.0] * 511]
    attempts = 0

    def load():
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("model unavailable")
        service.backend.model = model

    monkeypatch.setattr(service.backend, "load", load)
    items = [{"key": key, "type": "text", "text": "海滩"} for key in ("a", "b")]
    failed = service.embed(items)
    assert not failed["ok"] and not failed["vectors"]
    assert failed["errors"] == {key: "RuntimeError: model unavailable" for key in ("a", "b")}
    assert service.backend.model is None
    retry = service.embed(items[:1])
    assert retry["ok"] and "a" in retry["vectors"]
    assert attempts == 2
