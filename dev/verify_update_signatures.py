#!/usr/bin/env python3
"""Check a release's update signatures the way the app's updater checks them.

    python3 dev/verify_update_signatures.py <tauri.conf.json> <latest.json> <folder> [platform ...]
    python3 dev/verify_update_signatures.py --self-test

For every platform in latest.json, the file its url names (looked up by name in <folder>) must verify
with the platform's signature against the public key in tauri.conf.json, as tauri-plugin-updater does
it: minisign, the key ids equal, Ed25519 over the file's BLAKE2b-512 (or over the file itself, the
legacy form), the trusted comment's global signature, and a `version:` in that comment equal to
latest.json's version. Each platform named after <folder> must be in latest.json. Exits 1 on any
failure. Ed25519 is checked by the `openssl` command (OpenSSL 3), BLAKE2b by hashlib.
"""
import base64
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import urllib.parse

# DER prefix of an Ed25519 SubjectPublicKeyInfo; the 32-byte key follows
SPKI_ED25519 = bytes.fromhex("302a300506032b6570032100")
TRUSTED = "trusted comment: "


def public_key(conf_b64):
    """tauri.conf.json's pubkey (base64 of minisign's public key file): (key id, key)."""
    line = base64.b64decode(conf_b64).decode().strip().splitlines()[-1]
    raw = base64.b64decode(line)
    if len(raw) != 42 or raw[:2] != b"Ed":
        raise ValueError("the public key isn't a minisign Ed25519 key")
    return raw[2:10], raw[10:]


def signature(sig_b64):
    """A latest.json signature (base64 of minisign's signature file): (algorithm, key id, sig, trusted comment, global sig)."""
    lines = base64.b64decode(sig_b64).decode().strip().splitlines()
    if len(lines) != 4 or not lines[2].startswith(TRUSTED):
        raise ValueError("the signature isn't a minisign signature")
    raw, glob = base64.b64decode(lines[1]), base64.b64decode(lines[3])
    if len(raw) != 74 or raw[:2] not in (b"ED", b"Ed") or len(glob) != 64:
        raise ValueError("the signature isn't a minisign Ed25519 signature")
    return raw[:2], raw[2:10], raw[10:], lines[2][len(TRUSTED):], glob


def ed25519(key, sig, msg):
    """Whether `sig` is key's Ed25519 signature of `msg`; any openssl failure counts as no."""
    with tempfile.TemporaryDirectory() as d:
        paths = {}
        for name, data in (("key", SPKI_ED25519 + key), ("sig", sig), ("msg", msg)):
            paths[name] = os.path.join(d, name)
            with open(paths[name], "wb") as f:
                f.write(data)
        r = subprocess.run(
            ["openssl", "pkeyutl", "-verify", "-pubin", "-keyform", "DER", "-inkey", paths["key"],
             "-rawin", "-in", paths["msg"], "-sigfile", paths["sig"]],
            capture_output=True,
        )
        return r.returncode == 0


def version_problem(trusted, version):
    """The updater's check of a signed version (a `version:` field of the trusted comment), if one is there."""
    signed = next((f[len("version:"):] for f in trusted.split("\t") if f.startswith("version:")), None)
    if signed is not None and signed.lstrip("v") != version.lstrip("v"):
        return f"signed for version {signed}, but latest.json announces {version}"
    return None


def problem(pub, data, sig_b64, version):
    """Why `data` (bytes) doesn't pass the updater's checks with `sig_b64`, or None when it does."""
    key_id, key = pub
    alg, sig_key_id, sig, trusted, glob = signature(sig_b64)
    if sig_key_id != key_id:
        return f"signed with another key ({sig_key_id[::-1].hex().upper()}, the app has {key_id[::-1].hex().upper()})"
    msg = hashlib.blake2b(data, digest_size=64).digest() if alg == b"ED" else data
    if not ed25519(key, sig, msg):
        return "the signature doesn't match the file"
    if not ed25519(key, glob, sig + trusted.encode()):
        return "the trusted comment's signature doesn't match"
    return version_problem(trusted, version)


def self_test():
    """minisign-verify's own test vectors (key E7620F1842B4E81F, message b"test"), in Tauri's base64 wrapping."""
    wrap = lambda text: base64.b64encode(text.encode()).decode()
    key = "RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3"
    pub = public_key(wrap(f"untrusted comment: minisign public key E7620F1842B4E81F\n{key}\n"))
    head = "untrusted comment: signature from minisign secret key\n"
    prehashed = (
        "RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=",
        "timestamp:1556193335\tfile:test",
        "y/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg==",
    )
    legacy = (
        "RWQf6LRCGA9i59SLOFxz6NxvASXDJeRtuZykwQepbDEGt87ig1BNpWaVWuNrm73YiIiJbq71Wi+dP9eKL8OC351vwIasSSbXxwA=",
        "timestamp:1555779966\tfile:test",
        "QtKMXWyYcwdpZAlPF7tE2ENJkRd1ujvKjlj1m9RtHTBnZPa5WKU5uWRs5GoP5M/VqE81QFuMKI5k/SfNQUaOAA==",
    )
    sig = lambda s, trusted=None: wrap(f"{head}{s[0]}\n{TRUSTED}{trusted or s[1]}\n{s[2]}\n")
    assert problem(pub, b"test", sig(prehashed), "1.0.0") is None, "a good prehashed signature"
    assert problem(pub, b"test", sig(legacy), "1.0.0") is None, "a good legacy signature"
    assert "doesn't match the file" in problem(pub, b"Test", sig(prehashed), "1.0.0"), "another file"
    assert "trusted comment" in problem(pub, b"test", sig(prehashed, prehashed[1] + "\tversion:1.0.0"), "1.0.0"), "a changed comment"
    other = (b"\x00" * 8, pub[1])
    assert "another key" in problem(other, b"test", sig(prehashed), "1.0.0"), "another key id"
    flipped = (pub[0], bytes([pub[1][0] ^ 1]) + pub[1][1:])
    assert "doesn't match the file" in problem(flipped, b"test", sig(prehashed), "1.0.0"), "another key"
    assert version_problem("timestamp:1\tfile:x\tversion:0.1.15", "0.1.15") is None
    assert version_problem("timestamp:1\tfile:x\tversion:v0.1.15", "0.1.15") is None
    assert "0.1.14" in version_problem("timestamp:1\tfile:x\tversion:0.1.14", "0.1.15")
    assert version_problem("timestamp:1\tfile:x", "0.1.15") is None


def main(argv):
    if argv == ["--self-test"]:
        self_test()
        print("self-test passed")
        return 0
    if len(argv) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    conf, manifest, folder, required = argv[0], argv[1], argv[2], argv[3:]
    with open(conf, encoding="utf-8") as f:
        pub = public_key(json.load(f)["plugins"]["updater"]["pubkey"])
    with open(manifest, encoding="utf-8") as f:
        m = json.load(f)
    version, platforms = m.get("version", ""), m.get("platforms") or {}
    bad = [f"{p}: not in latest.json" for p in required if p not in platforms]
    for p, entry in sorted(platforms.items()):
        name = urllib.parse.unquote((entry.get("url") or "").rsplit("/", 1)[-1])
        path = os.path.join(folder, name)
        if not entry.get("signature") or not name or not os.path.isfile(path):
            why = f"no signature, or no file {name!r}"
        else:
            with open(path, "rb") as f:
                data = f.read()
            try:
                why = problem(pub, data, entry["signature"], version)
            except (ValueError, UnicodeDecodeError) as e:
                why = str(e)
        print(f"{p}: {name}: {why or 'signature verified'}")
        if why:
            bad.append(f"{p} ({name}): {why}")
    for b in bad:
        print(f"::error::{b}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
