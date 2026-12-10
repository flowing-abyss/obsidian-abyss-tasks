"""Identify the dedicated Obsidian process before offline vault restoration."""

import json
import os
from pathlib import Path
import re
import signal
import subprocess
import time


def processes():
    if os.name == "nt":
        command = "Get-CimInstance Win32_Process | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress"
        rows = json.loads(
            subprocess.check_output(
                ["powershell", "-NoProfile", "-Command", command], text=True
            )
            or "[]"
        )
        return [
            (
                int(row["ProcessId"]),
                row.get("ExecutablePath") or "",
                row.get("CommandLine") or "",
            )
            for row in rows
        ]
    result = []
    for line in subprocess.check_output(
        ["ps", "-ax", "-o", "pid=,command="], text=True
    ).splitlines():
        parts = line.strip().split(maxsplit=1)
        if len(parts) == 2:
            result.append((int(parts[0]), "", parts[1]))
    return result


def profile_owners(executable, profile):
    owners = set()
    for pid, binary, command in processes():
        if binary:
            if Path(binary).resolve() != executable:
                continue
        elif not command.startswith(str(executable) + " "):
            continue
        flag = re.search(
            r'(?:^|\s)--user-data-dir=(?:"([^"]+)"|\'([^\']+)\'|(.+?))(?=\s+--|$)',
            command,
        )
        arg = next((v for v in flag.groups() if v is not None), None) if flag else None
        if arg and Path(arg.strip()).resolve() == profile:
            owners.add(pid)
    return owners


def wait_for_exit(pid, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if all(other != pid for other, _, _ in processes()):
            return True
        time.sleep(0.15)
    return False


def stop_exclusive(owner, profile, vault, quit_native):
    exe = Path(owner["executable"]).resolve()
    pid = owner["pid"]
    if (
        owner.get("vault") != str(vault)
        or owner.get("profile") != str(profile)
        or not exe.is_file()
        or not isinstance(pid, int)
        or pid <= 1
    ):
        raise RuntimeError("Missing verified dedicated Obsidian process")
    same = profile_owners(exe, profile)
    if same != {pid}:
        if same or not wait_for_exit(pid, 0.3):
            raise RuntimeError(
                "Could not establish exclusive Obsidian process ownership"
            )
        return
    try:
        quit_native()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        pass
    if not wait_for_exit(pid, 5):
        if profile_owners(exe, profile) != {pid}:
            raise RuntimeError("Obsidian process identity changed before termination")
        os.kill(pid, signal.SIGTERM)
        if not wait_for_exit(pid, 8):
            if profile_owners(exe, profile) != {pid}:
                raise RuntimeError(
                    "Obsidian process identity changed before forced exit"
                )
            os.kill(pid, getattr(signal, "SIGKILL", signal.SIGTERM))
            if not wait_for_exit(pid, 5):
                raise RuntimeError("Dedicated Obsidian process is still running")
    if profile_owners(exe, profile):
        raise RuntimeError("A dedicated profile process restarted before restoration")
