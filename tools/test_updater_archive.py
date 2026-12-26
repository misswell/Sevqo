import base64
import io
import json
import plistlib
import tarfile
import tempfile
import unittest
from pathlib import Path

from validate_updater_archive import validate_archive, validate_manifest


class UpdaterArchiveTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "fixture.tar.gz"

    def archive(self, extra=(), *, executable=True, include_binary=True):
        info = plistlib.dumps({"CFBundleExecutable": "sevqo-desktop"})
        entries = [
            ("Sevqo.app", "dir", b""),
            ("Sevqo.app/Contents/Info.plist", "file", info),
        ]
        if include_binary:
            entries.append(("Sevqo.app/Contents/MacOS/sevqo-desktop", "exec" if executable else "file", b"binary"))
        with tarfile.open(self.path, "w:gz") as output:
            for name, kind, data in [*entries, *extra]:
                member = tarfile.TarInfo(name)
                if kind == "dir":
                    member.type = tarfile.DIRTYPE
                elif kind == "link":
                    member.type = tarfile.SYMTYPE
                    member.linkname = data
                else:
                    member.size = len(data)
                    member.mode = 0o755 if kind == "exec" else 0o644
                output.addfile(member, io.BytesIO(data) if kind in ("file", "exec") else None)
        return self.path

    def test_valid_app_allows_internal_framework_link(self):
        archive = self.archive([
            ("Sevqo.app/Contents/Frameworks/F.framework/Versions/Current", "link", "A"),
        ])
        validate_archive(archive)

    def test_rejects_appledouble_at_root_and_inside_app(self):
        for name in ("._Sevqo.app", "Sevqo.app/Contents/._Info.plist"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                validate_archive(self.archive([(name, "file", b"metadata")]))

    def test_rejects_other_root_and_path_traversal(self):
        for name in ("other", "../escape", "Sevqo.app/../../escape", "/Sevqo.app/escape"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                validate_archive(self.archive([(name, "file", b"bad")]))

    def test_rejects_escaping_link_and_entries_below_links(self):
        for entries in (
            [("Sevqo.app/escape", "link", "../../outside")],
            [("Sevqo.app/alias", "link", "Contents"), ("Sevqo.app/alias/file", "file", b"bad")],
        ):
            with self.subTest(entries=entries), self.assertRaises(ValueError):
                validate_archive(self.archive(entries))

    def test_requires_executable_named_by_plist(self):
        for options in ({"include_binary": False}, {"executable": False}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                validate_archive(self.archive(**options))

    def test_manifest_copies_signature_without_reencoding(self):
        path = self.path.with_name("latest.json")
        filename = "Sevqo_v0.1.13_macos_aarch64.app.tar.gz"
        raw = b"untrusted comment: test\nfixture\ntrusted comment: version:0.1.13\nfixture\n"
        signature = base64.b64encode(raw).decode()
        path.with_name(filename + ".sig").write_text(signature + "\n")
        item = {"url": "https://example.org/" + filename, "signature": signature}
        data = {"version": "0.1.13", "platforms": {"darwin-aarch64": item}}
        path.write_text(json.dumps(data))
        validate_manifest(path, ["aarch64"])
        item["signature"] = base64.b64encode(signature.encode()).decode()
        path.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, "differs"):
            validate_manifest(path, ["aarch64"])


if __name__ == "__main__":
    unittest.main()
