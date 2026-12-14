"""Wire format shared by the cloud worker (cloud/modal_grader.py) and the laptop
client (cloud_engine.py). Kept dependency-free beyond numpy so both sides import
the same code: a vector packed on one side unpacks bit-for-bit on the other.

A 1536-d embedding travels as base64 of little-endian float32 (8 KB of text),
about a sixth of the size of a JSON list of floats.
"""
from __future__ import annotations

import base64

import numpy as np

EMBED_DIM = 1536


def pack_vec(vec) -> str:
    arr = np.asarray(vec, dtype="<f4").ravel()
    return base64.b64encode(arr.tobytes()).decode("ascii")


def unpack_vec(text: str, dim: int = EMBED_DIM) -> np.ndarray:
    arr = np.frombuffer(base64.b64decode(text), dtype="<f4").astype(np.float32)
    if arr.shape != (dim,):
        raise ValueError(f"expected a {dim}-d vector, got {arr.shape[0]}")
    return arr
