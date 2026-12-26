#!/usr/bin/env python3
"""Validate the archive consumed by the macOS updater without extracting it."""

import base64
import json
import plistlib
import posixpath
import sys
import tarfile
from pathlib import Path
from urllib.parse import urlsplit

ROOT = "Sevqo.app"
INFO = f"{ROOT}/Contents/Info.plist"


def validate_archive(path):
    with tarfile.open(path, "r:gz") as archive:
        members = {}
        symlinks = set()
        for member in archive:
            name = member.name.rstrip("/")
            parts = name.split("/")
            if (not name or name.startswith("/") or "\\" in name
                    or any(part in ("", ".", "..") or part.startswith("._") for part in parts)
                    or parts[0] != ROOT):
                raise ValueError(f"unsafe archive path: {member.name!r}")
            if name in members:
                raise ValueError(f"duplicate archive path: {name!r}")
            if not (member.isdir() or member.isfile() or member.issym() or member.islnk()):
                raise ValueError(f"unsupported archive entry: {name!r}")
            if member.issym() or member.islnk():
                target = member.linkname
                if not target or target.startswith("/") or "\\" in target:
                    raise ValueError(f"unsafe link: {name!r}")
                base = posixpath.dirname(name) if member.issym() else ""
                resolved = posixpath.normpath(posixpath.join(base, target))
                if (resolved != ROOT and not resolved.startswith(ROOT + "/")) or any(
                    part.startswith("._") for part in resolved.split("/")
                ):
                    raise ValueError(f"link escapes app: {name!r}")
                if member.issym():
                    symlinks.add(name)
            members[name] = member

        if ROOT not in members or not members[ROOT].isdir():
            raise ValueError("missing app root directory")
        for name, member in members.items():
            parent = posixpath.dirname(name)
            while parent:
                if parent in symlinks:
                    raise ValueError(f"entry nested under symlink: {name!r}")
                parent = posixpath.dirname(parent)
            if member.islnk():
                target = posixpath.normpath(member.linkname)
                if target not in members or not members[target].isfile():
                    raise ValueError(f"invalid hard link: {name!r}")

        info = members.get(INFO)
        if info is None or not info.isfile() or info.size > 1024 * 1024:
            raise ValueError("missing or invalid Info.plist")
        stream = archive.extractfile(info)
        if stream is None:
            raise ValueError("cannot read Info.plist")
        executable = plistlib.load(stream).get("CFBundleExecutable")
        if (not isinstance(executable, str) or not executable or executable in (".", "..")
                or "/" in executable or "\\" in executable or executable.startswith("._")):
            raise ValueError("invalid CFBundleExecutable")
        main = members.get(f"{ROOT}/Contents/MacOS/{executable}")
        if main is None or not main.isfile() or not (main.mode & 0o111):
            raise ValueError("missing or non-executable app main binary")


def validate_manifest(path, architectures):
    """Check the exact string consumed by Tauri against each signed sidecar."""
    manifest = Path(path)
    data = json.loads(manifest.read_text(encoding="utf-8"))
    if set(data["platforms"]) != {f"darwin-{arch}" for arch in architectures}:
        raise ValueError("unexpected updater platforms")
    for arch in architectures:
        item = data["platforms"][f"darwin-{arch}"]
        filename = posixpath.basename(urlsplit(item["url"]).path)
        if not filename.endswith(f"_{arch}.app.tar.gz"):
            raise ValueError(f"wrong updater filename for {arch}")
        signature = (manifest.parent / (filename + ".sig")).read_text(encoding="ascii").strip()
        if item["signature"] != signature:
            raise ValueError(f"manifest signature differs from .sig for {arch}")
        lines = base64.b64decode(signature, validate=True).decode("utf-8").splitlines()
        if (len(lines) != 4 or not lines[0].startswith("untrusted comment:")
                or not lines[2].startswith("trusted comment:")
                or f"version:{data['version']}" not in lines[2].split()):
            raise ValueError(f"invalid updater signature encoding or version for {arch}")


def main():
    if len(sys.argv) >= 4 and sys.argv[1] == "--manifest":
        validate_manifest(sys.argv[2], sys.argv[3:])
        print("Updater manifest validated")
        return
    if len(sys.argv) != 2:
        raise SystemExit("usage: validate_updater_archive.py <archive.tar.gz>")
    try:
        validate_archive(sys.argv[1])
    except (OSError, tarfile.TarError, ValueError, plistlib.InvalidFileException) as error:
        raise SystemExit(f"Invalid updater archive: {error}") from error
    print("Updater archive validated")


if __name__ == "__main__":
    main()
