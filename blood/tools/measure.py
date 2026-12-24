#!/usr/bin/env python3
"""Time a command over a few runs and print the medians as one JSON line.

Wall time, CPU time (user and system, all threads) and peak memory come from
wait4, so they cover the whole process. Every file named with --warm is read
once first, so all runs find it in the page cache.
"""

import argparse
import json
import os
import statistics
import subprocess
import time


def run(command, env):
    start = time.perf_counter()
    process = subprocess.Popen(command, env=env, stdout=subprocess.DEVNULL)
    _, status, usage = os.wait4(process.pid, 0)
    wall = time.perf_counter() - start
    process.returncode = os.waitstatus_to_exitcode(status)
    if process.returncode != 0:
        raise SystemExit(f"{command[0]} failed with {process.returncode}")
    return wall, usage.ru_utime + usage.ru_stime, usage.ru_maxrss


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=int, default=7)
    parser.add_argument("--label", default="")
    parser.add_argument("--warm", action="append", default=[])
    parser.add_argument("command", nargs=argparse.REMAINDER)
    arguments = parser.parse_args()
    command = arguments.command[1:] if arguments.command[:1] == ["--"] else arguments.command
    for path in arguments.warm:
        with open(path, "rb", buffering=0) as file:
            while file.read(1 << 24):
                pass
    load = os.getloadavg()[0]
    samples = [run(command, os.environ) for _ in range(arguments.runs)]
    wall, cpu, memory = zip(*samples)
    print(json.dumps({
        "label": arguments.label,
        "runs": arguments.runs,
        "wallMs": round(statistics.median(wall) * 1000, 1),
        "wallMinMs": round(min(wall) * 1000, 1),
        "cpuMs": round(statistics.median(cpu) * 1000, 1),
        "peakMb": round(max(memory) / 1024, 1),
        "loadBefore": round(load, 2),
    }))


if __name__ == "__main__":
    main()
