import hashlib
import io
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

TOOLS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS_DIR))

import fetch_model

ROOT = TOOLS_DIR.parent


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class FakeResponse:
    def __init__(self, status: int, body: bytes = b"", headers=None):
        self.status = status
        self.headers = headers or {}
        self.body = io.BytesIO(body)
        self.closed = False

    def read(self, size: int = -1) -> bytes:
        return self.body.read(size)

    def close(self) -> None:
        self.closed = True


class FetchModelTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.out = Path(self.temp.name)
        self.patch("OUT", str(self.out))
        self.patch("DEADLINE", None)
        self.patch("MAX_ATTEMPTS", 1)
        patcher = mock.patch.object(fetch_model.time, "sleep", lambda _: None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def patch(self, name: str, value) -> None:
        patcher = mock.patch.object(fetch_model, name, value)
        patcher.start()
        self.addCleanup(patcher.stop)

    def fake_network(self, responder):
        calls = []

        def urlopen(request, timeout=None):
            range_header = request.get_header("Range")
            calls.append((request.full_url, range_header, timeout))
            return responder(len(calls), request.full_url, range_header)

        patcher = mock.patch.object(
            fetch_model.urllib.request,
            "urlopen",
            side_effect=urlopen,
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        return calls

    def test_manifest_matches_rust_authority(self):
        source = (ROOT / "crates/sevqo-engine/src/model.rs").read_text(encoding="utf-8")
        repo = re.search(r'pub const MODEL_REPO: &str = "([^"]+)"', source).group(1)
        revision = re.search(r'pub const MODEL_REVISION: &str = "([^"]+)"', source).group(1)
        block = source.split("pub const FILES:", 1)[1].split("];", 1)[0]
        entries = re.findall(
            r'ModelFile\s*\{\s*path:\s*"([^"]+)",\s*size:\s*([\d_]+),\s*'
            r'sha256:\s*"([0-9a-f]+)"',
            block,
            re.S,
        )
        rust_files = [
            (path, int(size.replace("_", "")), digest)
            for path, size, digest in entries
        ]

        self.assertEqual(fetch_model.REPO, repo)
        self.assertEqual(fetch_model.MODEL_REVISION, revision)
        self.assertEqual(len(revision), 40)
        self.assertEqual(fetch_model.FILES, rust_files)
        self.assertEqual(
            next(size for path, size, _ in fetch_model.FILES if path == "README.md"),
            22234,
        )
        self.assertTrue(
            all(re.fullmatch(r"[0-9a-f]{64}", digest) for _, _, digest in fetch_model.FILES)
        )

    def test_part_uses_pinned_revision_and_resumes_with_range(self):
        data = b"0123456789"
        final = self.out / "nested" / "weights.bin"
        final.parent.mkdir(parents=True)
        part = Path(str(final) + ".part")
        part.write_bytes(data[:4])
        calls = self.fake_network(
            lambda _, __, ___: FakeResponse(
                206,
                data[4:],
                {"Content-Range": "bytes 4-9/10"},
            )
        )

        self.assertTrue(fetch_model.pull("nested/weights.bin", len(data), sha256(data)))
        expected_url = (
            f"{fetch_model.ENDPOINTS[0]}/{fetch_model.REPO}/resolve/"
            f"{fetch_model.MODEL_REVISION}/nested/weights.bin?download=true"
        )
        self.assertEqual(calls, [(expected_url, "bytes=4-", 60)])
        self.assertNotIn("/resolve/main/", calls[0][0])
        self.assertEqual(final.read_bytes(), data)
        self.assertFalse(part.exists())

    def test_ignored_range_restarts_from_zero_without_appending(self):
        data = b"abcdefghij"
        final = self.out / "ignored.bin"
        part = Path(str(final) + ".part")
        part.write_bytes(b"xxxx")
        calls = self.fake_network(
            lambda _, __, ___: FakeResponse(200, data)
        )

        self.assertTrue(fetch_model.pull("ignored.bin", len(data), sha256(data)))
        self.assertEqual([call[1] for call in calls], ["bytes=4-", "bytes=0-"])
        self.assertEqual(final.read_bytes(), data)
        self.assertFalse(part.exists())

    def test_invalid_content_range_is_rejected_without_writing(self):
        data = b"abcdefghij"
        final = self.out / "range.bin"
        part = Path(str(final) + ".part")
        invalid_headers = [
            "bytes 0-9/10",
            "bytes 4-9/9",
            "bytes 4-10/10",
            "bytes 4-3/10",
            "bytes nope/10",
            None,
        ]

        for header in invalid_headers:
            with self.subTest(header=header):
                part.write_bytes(data[:4])
                if final.exists():
                    final.unlink()
                headers = {} if header is None else {"Content-Range": header}
                with mock.patch.object(
                    fetch_model.urllib.request,
                    "urlopen",
                    return_value=FakeResponse(206, data[4:], headers),
                ):
                    self.assertFalse(
                        fetch_model.pull("range.bin", len(data), sha256(data))
                    )
                self.assertEqual(part.read_bytes(), data[:4])
                self.assertFalse(final.exists())

    def test_wrong_sha_is_rejected_and_existing_file_is_preserved(self):
        data = b"expected-content"
        wrong = b"X" * len(data)
        final = self.out / "protected.bin"
        final.write_bytes(b"existing-old")
        part = Path(str(final) + ".part")
        self.fake_network(lambda _, __, ___: FakeResponse(200, wrong))

        self.assertFalse(fetch_model.pull("protected.bin", len(data), sha256(data)))
        self.assertEqual(final.read_bytes(), b"existing-old")
        self.assertFalse(part.exists())

    def test_corrupt_part_mismatches_then_retries_from_zero(self):
        data = b"abcdefghij"
        final = self.out / "resume.bin"
        final.write_bytes(b"known-bad")
        part = Path(str(final) + ".part")
        part.write_bytes(b"XXXXX")
        self.patch("MAX_ATTEMPTS", 2)

        def responder(attempt, _, range_header):
            if attempt == 1:
                self.assertEqual(range_header, "bytes=5-")
                return FakeResponse(206, data[5:], {"Content-Range": "bytes 5-9/10"})
            self.assertEqual(final.read_bytes(), b"known-bad")
            self.assertEqual(range_header, "bytes=0-")
            return FakeResponse(200, data)

        calls = self.fake_network(responder)
        self.assertTrue(fetch_model.pull("resume.bin", len(data), sha256(data)))
        self.assertEqual([call[1] for call in calls], ["bytes=5-", "bytes=0-"])
        self.assertEqual(final.read_bytes(), data)
        self.assertFalse(part.exists())

    def test_local_sidecar_alone_is_not_trusted(self):
        good = b"trusted123"
        corrupt = b"localonly1"
        final = self.out / "local.bin"
        final.write_bytes(corrupt)
        sidecar = Path(str(final) + ".sha256.json")
        sidecar.write_text(
            json.dumps({"path": "local.bin", "size": len(corrupt), "sha256": sha256(corrupt)}),
            encoding="utf-8",
        )
        calls = self.fake_network(lambda _, __, ___: FakeResponse(200, good))

        self.assertTrue(fetch_model.pull("local.bin", len(good), sha256(good)))
        self.assertEqual(len(calls), 1)
        self.assertEqual(final.read_bytes(), good)
        self.assertEqual(json.loads(sidecar.read_text(encoding="utf-8"))["sha256"], sha256(good))

    def test_valid_existing_file_skips_network(self):
        data = b"already-good"
        final = self.out / "existing.bin"
        final.write_bytes(data)
        with mock.patch.object(
            fetch_model.urllib.request,
            "urlopen",
            side_effect=AssertionError("network must not be called"),
        ):
            self.assertTrue(fetch_model.pull("existing.bin", len(data), sha256(data)))

    def test_default_out_honors_model_home(self):
        with mock.patch.dict(os.environ, {"SEVQO_MODEL_HOME": str(self.out)}):
            self.assertEqual(fetch_model.default_out(), str(self.out))


if __name__ == "__main__":
    unittest.main()
