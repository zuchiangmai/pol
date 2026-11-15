#!/usr/bin/env python3
"""Writes vectors/cid.json and vectors/multikey.json with code that shares
nothing with packages/zu: hashlib for SHA-256, and base32/base58 written out
here, so that the TypeScript core is checked against a second implementation.

Run: python3 -I scripts/vectors/independent.py
"""
import base64, hashlib, json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

def b32(data: bytes) -> str:
    return base64.b32encode(data).decode().lower().rstrip("=")

def cid_bytes(codec: int, data: bytes) -> bytes:
    return bytes([1, codec, 0x12, 0x20]) + hashlib.sha256(data).digest()

def cid_str(codec: int, data: bytes) -> str:
    return "b" + b32(cid_bytes(codec, data))

B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"

def b58decode(s: str) -> bytes:
    n = 0
    for ch in s:
        n = n * 58 + B58.index(ch)
    body = n.to_bytes((n.bit_length() + 7) // 8, "big") if n else b""
    return b"\x00" * (len(s) - len(s.lstrip("1"))) + body

def b58encode(b: bytes) -> str:
    n = int.from_bytes(b, "big")
    out = ""
    while n:
        n, r = divmod(n, 58)
        out = B58[r] + out
    return "1" * (len(b) - len(b.lstrip(b"\x00"))) + out

# ---------------------------------------------------------------- CIDs
raw_hello = cid_bytes(0x55, b"hello")
drisl_empty_map = cid_bytes(0x71, bytes([0xA0]))  # the DRISL encoding of {}
valid = [
    {"name": "raw CID of the bytes 'hello'", "string": cid_str(0x55, b"hello"), "hex": raw_hello.hex(), "codec": "raw",
     "data_hex": b"hello".hex()},
    {"name": "DRISL CID of an empty map", "string": cid_str(0x71, bytes([0xA0])), "hex": drisl_empty_map.hex(), "codec": "drisl",
     "data_hex": "a0"},
    {"name": "example from specs/data-model.md", "string": "bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a",
     "hex": base64.b32decode("afyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a".upper() + "======").hex(), "codec": "drisl"},
]
good = cid_str(0x55, b"hello")
def with_bytes(b: bytes) -> str:
    return "b" + b32(b)
invalid = [
    {"name": "uppercase base32", "string": "B" + good[1:].upper()},
    {"name": "no b prefix", "string": good[1:]},
    {"name": "base32 with padding", "string": good + "======"},
    {"name": "CIDv0 (base58 multihash)", "string": "QmdfTbBqBPQ7VNxZEYEj14VmRuZBkqFbiwReogJgS1zR1n"},
    {"name": "codec dag-pb 0x70", "string": with_bytes(bytes([1, 0x70, 0x12, 0x20]) + hashlib.sha256(b"hello").digest())},
    {"name": "hash sha-1", "string": with_bytes(bytes([1, 0x55, 0x11, 0x14]) + hashlib.sha1(b"hello").digest())},
    {"name": "digest one byte short", "string": with_bytes(raw_hello[:-1])},
    {"name": "one byte too many", "string": with_bytes(raw_hello + b"\x00")},
    {"name": "version 0", "string": with_bytes(bytes([0]) + raw_hello[1:])},
    # 36 bytes = 288 bits = 57.6 base32 characters; the last character carries
    # 2 unused bits, which must be zero.
    {"name": "non-zero unused bits in the last character", "string": good[:-1] + "abcdefghijklmnopqrstuvwxyz234567"[
        ("abcdefghijklmnopqrstuvwxyz234567".index(good[-1]) | 1)]},
]
assert invalid[-1]["string"] != good

# ------------------------------------------------------------ multikeys
spec_key = "z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK"  # specs/cryptography.md
raw = b58decode(spec_key[1:])
assert raw[:2] == bytes([0xED, 0x01]) and len(raw) == 34
rfc_pub = bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
multikey = {
    "valid": [
        {"name": "example from specs/cryptography.md", "multikey": spec_key, "public_key_hex": raw[2:].hex()},
        {"name": "RFC 8032 TEST 1 public key", "multikey": "z" + b58encode(bytes([0xED, 0x01]) + rfc_pub), "public_key_hex": rfc_pub.hex()},
    ],
    "invalid": [
        {"name": "no z prefix", "multikey": spec_key[1:]},
        {"name": "secp256k1 key (did:key example in specs/did.md)", "multikey": "zQ3shZc2QzApp2oymGvQbzP8eKheVshBHbU4ZYjeXqwSKEn6N"},
        {"name": "key one byte short", "multikey": "z" + b58encode(raw[:-1])},
        {"name": "base58 alphabet excludes 0", "multikey": spec_key[:-1] + "0"},
    ],
}

def dump(name, data):
    with open(os.path.join(ROOT, "vectors", name), "w") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")

dump("cid.json", {"about": "DASL CIDs (specs/data-model.md, Link and CID Formats). Written by scripts/vectors/independent.py.",
                  "valid": valid, "invalid": invalid})
dump("multikey.json", {"about": "Ed25519 public keys as multikey strings (specs/cryptography.md, Public Key Encoding). Written by scripts/vectors/independent.py.",
                       **multikey})
print("wrote vectors/cid.json, vectors/multikey.json")
