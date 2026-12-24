#!/usr/bin/env python3
"""Make damaged copies of a Demo, to compare how the parsers deal with them.

    tools/damage.py DEMO FOLDER

Each copy lacks something that finding the parts of a Demo relies on.
"""

import struct
import sys
from pathlib import Path

FULL_PACKET = 13


def varint(data, at):
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 127) << shift
        shift += 7
        if byte < 128 or shift >= 35:
            return value, at


def frames(data):
    """Start, kind and end of every frame up to the one that says stop."""
    at = 16
    while at + 3 <= len(data):
        start = at
        command, at = varint(data, at)
        _, at = varint(data, at)
        size, at = varint(data, at)
        at += size
        yield start, command & 63, at
        if command & 63 == 0:
            return


def main():
    demo, folder = Path(sys.argv[1]), Path(sys.argv[2])
    folder.mkdir(parents=True, exist_ok=True)
    data = demo.read_bytes()
    every = list(frames(data))
    full = [index for index, (_, kind, _) in enumerate(every) if kind == FULL_PACKET]
    info = struct.unpack_from("<I", data, 8)[0]

    def write(name, content):
        (folder / f"{name}.dem").write_bytes(content)

    # Ends in the middle of a frame, and names an end that is not there.
    write("cut", data[: len(data) * 2 // 3])
    # Ends behind a frame.
    write("clean", data[: every[full[-2] + 100][0]])
    # A full packet reaches the end of the file.
    write("fullend", data[: every[full[-2]][2]])
    # The recording stopped before it could say how long it was.
    write("noinfo", data[:8] + bytes(8) + data[16:])
    # One full packet is missing, so the next comes after twice the time.
    start, _, end = every[full[len(full) // 2]]
    write("missing", data[:8] + struct.pack("<I", info - (end - start)) + data[12:start] + data[end:])
    # Too short to have anything in it, and not a Demo at all.
    write("short", data[:100_000])
    write("text", b"hello, this is no demo at all")


if __name__ == "__main__":
    main()
