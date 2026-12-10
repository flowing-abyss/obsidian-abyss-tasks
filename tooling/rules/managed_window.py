"""Preserve the dedicated window's AeroSpace placement and the previously focused workspace."""

import json
import shutil
import subprocess


def aero(*args):
    return subprocess.check_output(["aerospace", *args], text=True)


def windows(selector):
    fields = "%{window-id} %{app-pid} %{workspace} %{window-layout}"
    return json.loads(aero("list-windows", selector, "--format", fields, "--json"))


def dedicated(pid):
    matches = [w for w in windows("--all") if w["app-pid"] == pid]
    if len(matches) != 1:
        raise RuntimeError("Cannot identify a single dedicated AeroSpace window")
    return matches[0]


def capture(pid):
    if not shutil.which("aerospace"):
        return None
    focused = windows("--focused")
    workspace = json.loads(
        aero("list-workspaces", "--focused", "--format", "%{workspace}", "--json")
    )
    if len(workspace) != 1 or len(focused) > 1:
        raise RuntimeError("Could not identify initial AeroSpace focus")
    return {
        "dedicated": dedicated(pid),
        "focused": focused[0] if focused else None,
        "workspace": workspace[0]["workspace"],
    }


def foreground(pid, initial):
    if initial:
        aero("focus", "--window-id", str(dedicated(pid)["window-id"]))


def place(pid, initial):
    if not initial:
        return
    ours, prior = dedicated(pid), initial["dedicated"]
    wid = str(ours["window-id"])
    if ours["workspace"] != prior["workspace"]:
        aero("move-node-to-workspace", "--window-id", wid, "--", prior["workspace"])
    if (ours["window-layout"] == "floating") != (prior["window-layout"] == "floating"):
        aero(
            "layout",
            "--window-id",
            wid,
            "floating" if prior["window-layout"] == "floating" else "tiling",
        )


def restore_focus(pid, initial):
    if not initial:
        return
    old = initial["focused"]
    if old is None:
        selected = json.loads(
            aero("list-workspaces", "--focused", "--format", "%{workspace}", "--json")
        )
        if windows("--focused") or selected != [{"workspace": initial["workspace"]}]:
            aero("workspace", "--", initial["workspace"])
        return
    if old["window-id"] == initial["dedicated"]["window-id"]:
        target = dedicated(pid)
    else:
        # Another app may have closed while the test ran. Never target a recycled window ID.
        target = next(
            (
                w
                for w in windows("--all")
                if w["window-id"] == old["window-id"] and w["app-pid"] == old["app-pid"]
            ),
            None,
        )
        if target is None:
            raise RuntimeError("The originally focused window no longer exists")
        if target["workspace"] != old["workspace"]:
            raise RuntimeError(
                "The originally focused window moved to a different workspace"
            )
    focused = windows("--focused")
    if (
        len(focused) == 1
        and focused[0]["window-id"] == target["window-id"]
        and focused[0]["app-pid"] == target["app-pid"]
    ):
        return
    aero("focus", "--window-id", str(target["window-id"]))


def comparable(state):
    if not state:
        return None
    w, f = state["dedicated"], state["focused"]
    focus = (
        None
        if f is None
        else (
            "dedicated"
            if f["window-id"] == w["window-id"]
            else [f["app-pid"], f["window-id"]]
        )
    )
    return (w["workspace"], w["window-layout"], state["workspace"], focus)
