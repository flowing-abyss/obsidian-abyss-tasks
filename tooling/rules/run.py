#!/usr/bin/env python3
"""Run native Rules checks in an exclusively registered dev-vault-tasks Obsidian profile."""

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time
import managed_window
from processes import profile_owners, stop_exclusive, wait_for_exit

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
NAME = "dev-vault-tasks"
PLUGIN = "abyss-tasks"
NAMESPACE = "__abyss_rules_native_qa__"


def inventory(root):
    result = {}
    for p in root.rglob("*"):
        kind = "link" if p.is_symlink() else "file" if p.is_file() else "dir"
        value = (
            os.readlink(p) if kind == "link" else digest(p) if kind == "file" else ""
        )
        result[str(p.relative_to(root))] = (kind, value)
    return result


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def save(file, value):
    file.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")


def cli(*args, timeout=60):
    proc = subprocess.run(
        ["obsidian", "vault=" + NAME, *args],
        text=True,
        capture_output=True,
        timeout=timeout,
        check=True,
    )
    response = (proc.stdout + proc.stderr).strip()
    if response.startswith(("Error:", "Evaluation error:")):
        raise RuntimeError(response)
    return response


@contextmanager
def exclusive_vault(vault):
    """Two driver processes must never install into the same dev vault concurrently."""
    identity = hashlib.sha256(os.fsencode(vault.resolve())).hexdigest()
    name = Path(tempfile.gettempdir()) / ("abyss-rules-" + identity + ".lock")
    with name.open("a+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt

                lock.seek(0)
                if not lock.read(1):
                    lock.write(b"1")
                    lock.flush()
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError(
                "Another native Rules transaction owns " + str(vault)
            ) from error
        yield


def contained(vault, relative):
    endpoint = vault / relative
    if endpoint != endpoint.resolve() or vault not in endpoint.parents:
        raise ValueError("Refusing a linked or external vault path: " + str(endpoint))
    return endpoint


def parse_args():
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=r"""Example (run from the checkout):
  python3 tooling/rules/run.py --vault /path/to/dev-vault-tasks --profile /path/to/isolated/Obsidian \
    --settings docs/performance/rules-before/settings.json --out docs/qa/rules-matrix

Use --ui --css dist/styles.css for UI, reload and offline-reopen acceptance. Use
--performance for the native twenty-run workload. --bundle defaults to main.js.
--reference compares the initial vault to an additional preserved copy. Every run
writes restoration.json and keeps the backup location in recovery-path.txt.""",
    )
    parser.add_argument("--vault", type=Path, required=True)
    parser.add_argument(
        "--profile",
        type=Path,
        required=True,
        help="Dedicated Obsidian user-data-dir, registered to this vault only",
    )
    parser.add_argument(
        "--settings",
        type=Path,
        required=True,
        help="Canonical performance settings.json with provider disabled",
    )
    parser.add_argument("--bundle", type=Path, default=REPO / "main.js")
    parser.add_argument(
        "--css", type=Path, help="CSS for the same native candidate (required for UI)"
    )
    parser.add_argument(
        "--reference", type=Path, help="Optional independent full-vault snapshot"
    )
    parser.add_argument(
        "--out",
        type=Path,
        required=True,
        help="Fresh evidence directory outside the vault",
    )
    parser.add_argument(
        "--maximize-window",
        action="store_true",
        help="Temporarily use the dedicated foreground maximized window and restore its original placement",
    )
    parser.add_argument(
        "--filter",
        help="Optional case ID regex, including lifecycle or cold-archive to isolate native recovery",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--ui",
        action="store_true",
        help="Author all fourteen recipes through the real panel and reopen the dev host",
    )
    mode.add_argument(
        "--performance",
        action="store_true",
        help="Run the twenty-sample focused native Rules workload",
    )
    return parser.parse_args()


def registered(profile, vault):
    data = json.loads((profile / "obsidian.json").read_bytes())
    paths = [Path(v["path"]).resolve() for v in data.get("vaults", {}).values()]
    if paths != [vault]:
        raise ValueError("This profile must register only the supplied dev-vault-tasks")


def candidate_settings(file, scope, ui):
    settings = json.loads(file.read_bytes())
    if settings.get("commandMode", {}).get("provider") != "disabled":
        raise ValueError("Native QA requires provider-disabled settings")
    settings["taskIgnoreQuery"] = 'NOT "' + NAMESPACE + '/"'
    settings["taskFilePath"] = scope + "/inbox.md"
    settings["taskArchivePath"] = scope + ("/13/archive.md" if ui else "/archive.md")
    settings["taskPrefix"] = ""
    settings["taskStatuses"] = [
        s for s in settings["taskStatuses"] if s["symbol"] not in ["?", "r"]
    ] + [
        {
            "id": "qa-waiting",
            "symbol": "?",
            "name": "Waiting",
            "type": "todo",
            "icon": "",
        },
        {
            "id": "qa-review",
            "symbol": "r",
            "name": "Review",
            "type": "in-progress",
            "icon": "",
        },
    ]
    return settings


class Transaction:
    def __init__(self, args):
        self.args = args
        self.vault, self.out, self.profile = (
            args.vault.resolve(),
            args.out.resolve(),
            args.profile.resolve(),
        )
        if (
            self.vault.name != NAME
            or self.out == self.vault
            or self.vault in self.out.parents
            or not self.vault.is_dir()
        ):
            raise ValueError(
                "The fixture must be the existing dev-vault-tasks and output must be outside it"
            )
        registered(self.profile, self.vault)
        if (
            (self.vault / NAMESPACE).exists()
            or (self.vault / NAMESPACE).is_symlink()
            or (args.ui and not args.css)
        ):
            raise ValueError(
                "Use a vacant QA namespace and supply candidate --css for UI acceptance"
            )
        self.out.mkdir(parents=True, exist_ok=False)
        (self.out / "cases").mkdir()
        self.temp = Path(tempfile.mkdtemp(prefix="abyss-native-rules-")).resolve()
        self.original = self.temp / "original"
        shutil.copytree(self.vault, self.original, symlinks=True)
        self.expected = inventory(self.original)
        if args.reference and self.expected != inventory(args.reference.resolve()):
            raise RuntimeError("Dev vault differs from the independent reference")
        self.scope = NAMESPACE + ("/recipes" if args.ui else "/case")
        self.cfg = dict(
            vault=str(self.vault),
            profile=str(self.profile),
            out=str(self.out),
            temp=str(self.temp),
            namespace=NAMESPACE,
            scope=self.scope,
            filter=args.filter,
            bundle=digest(args.bundle),
            css=digest(args.css) if args.css else None,
        )
        self.bundle = self.temp / "harness.cjs"
        entry = (
            "ui/native.mts"
            if args.ui
            else "performance.mts" if args.performance else "matrix.mts"
        )
        subprocess.run(
            [
                "pnpm",
                "exec",
                "esbuild",
                str(HERE / entry),
                "--bundle",
                "--platform=node",
                "--format=iife",
                "--global-name=RuleQa",
                "--external:electron",
                "--outfile=" + str(self.bundle),
            ],
            cwd=REPO,
            check=True,
        )
        self.cfg["protocol"] = digest(self.bundle)
        save(self.temp / "config.json", self.cfg)
        self.src = self.temp / "candidate"
        self.src.mkdir()
        shutil.copy2(args.bundle, self.src / "main.js")
        if args.css:
            shutil.copy2(args.css, self.src / "styles.css")
        shutil.copy2(REPO / "manifest.json", self.src / "manifest.json")
        if json.loads((self.src / "manifest.json").read_bytes())["id"] != PLUGIN:
            raise ValueError("Incorrect plugin manifest")
        save(
            self.src / "data.json",
            candidate_settings(args.settings, self.scope, args.ui),
        )
        save(self.src / "state.json", {"schemaVersion": 2, "views": {}})
        (self.out / "recovery-path.txt").write_text(str(self.temp) + "\n")
        self.stopped = False
        self.closed = False
        self.owner = None
        self.exe = None
        self.measurement_requested = False
        self.manager = None
        self.phase_result = None
        self.unacknowledged = None
        self.install_attempted = False
        self.host = None

    def native(self, operation):
        runner = self.temp / (operation + ".cjs")
        runner.write_text(
            self.bundle.read_text()
            + "\n;RuleQa.bind({application:app,fs:require('node:fs'),path:require('node:path'),hashes:require('node:crypto'),remote:require('electron').remote,document:activeDocument,window:activeWindow});RuleQa."
            + operation
            + "("
            + json.dumps(self.cfg)
            + ")"
        )
        result = cli(
            "eval",
            'code=eval(require("node:fs").readFileSync('
            + json.dumps(str(runner))
            + ',"utf8"))',
        )
        if not result.startswith("=> "):
            raise RuntimeError(result)
        return result[3:]

    def cancel(self, *_):
        self.stopped = True
        (self.temp / "cancel").touch()

    def change(self, name, operation):
        self.unacknowledged = name
        result = operation()
        self.unacknowledged = None
        return result

    def monitor(self, operation, result_name, timeout=1200):
        if self.stopped:
            raise RuntimeError("Native transaction cancelled before " + operation)
        result = self.out / result_name
        self.phase_result = result
        print(operation, self.native(operation), flush=True)
        deadline, last = time.monotonic() + timeout, None
        while not result.exists():
            if self.stopped or time.monotonic() > deadline:
                self.cancel()
                for _ in range(75):
                    if result.exists():
                        json.loads(result.read_bytes())
                        self.phase_result = None
                        break
                    time.sleep(0.2)
                raise RuntimeError("Cancelled or timed out in " + operation)
            progress = self.out / "progress.json"
            if progress.exists():
                current = json.loads(progress.read_bytes())
                if current != last and (
                    current.get("done", 0) % 10 == 0 or self.args.ui
                ):
                    print("Progress", current, flush=True)
                last = current
            time.sleep(0.3)
        payload = json.loads(result.read_bytes())
        self.phase_result = None
        if (
            payload.get("error")
            or payload.get("runnerError")
            or payload.get("passed") is False
        ):
            raise RuntimeError(
                operation
                + " failed, see "
                + str(result)
                + ": "
                + str(
                    payload.get("error")
                    or payload.get("runnerError")
                    or [
                        r.get("id")
                        for r in payload.get("results", [])
                        if not r["passed"]
                    ]
                )
            )
        return payload

    def capture_logs(self, stage):
        (self.out / ("errors-" + stage + ".txt")).write_text(cli("dev:errors") + "\n")
        (self.out / ("console-" + stage + ".txt")).write_text(
            cli("dev:console", "level=error") + "\n"
        )

    def check_logs(self, earlier, later):
        for kind in ["errors", "console"]:
            if (self.out / (kind + "-" + earlier + ".txt")).read_bytes() != (
                self.out / (kind + "-" + later + ".txt")
            ).read_bytes():
                raise RuntimeError(
                    "New captured "
                    + kind
                    + " while running native checks; inspect "
                    + str(self.out)
                )

    def reopen(self):
        registered(self.profile, self.vault)
        if not self.exe or not self.exe.is_file():
            raise RuntimeError("Native host executable unavailable")
        with (self.temp / "reopen.log").open("ab") as log:
            subprocess.Popen(
                [str(self.exe), "--user-data-dir=" + str(self.profile)],
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=log,
                start_new_session=True,
            )
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            try:
                actual = json.loads(self.native("identity"))
                if actual["profile"] == str(self.profile) and actual["vault"] == str(
                    self.vault
                ):
                    self.closed = False
                    self.owner = actual
                    return actual
            except (RuntimeError, ValueError, subprocess.SubprocessError):
                pass
            time.sleep(0.5)
        raise RuntimeError("Isolated dev host did not reopen")

    def measurement_window(self, stage):
        if not self.args.maximize_window:
            return
        self.measurement_requested = True
        managed_window.foreground(self.owner["pid"], self.manager)
        state = json.loads(self.native("prepareForeground"))
        save(self.out / ("window-measurement-" + stage + ".json"), state)
        if not state["maximized"] or not state["focused"]:
            raise RuntimeError(
                "Dedicated measurement window did not maximize and focus"
            )

    def restore_window(self):
        pid = self.owner["pid"]
        managed_window.place(pid, self.manager)
        self.native("restoreWindow")
        managed_window.restore_focus(pid, self.manager)
        proof = json.loads(self.native("verifyWindow"))
        current = managed_window.capture(pid)
        proof["manager"] = {
            "before": self.manager,
            "after": current,
            "matched": managed_window.comparable(self.manager)
            == managed_window.comparable(current),
        }
        save(self.out / "window-restoration.json", proof)
        if not proof["matched"] or not proof["manager"]["matched"]:
            raise RuntimeError(
                "Dedicated native or managed window did not return to its original placement"
            )

    def stop_for_restoration(self):
        registered(self.profile, self.vault)
        if not self.owner:
            raise RuntimeError("No verified isolated process for restoration")
        stop_exclusive(
            self.owner, self.profile, self.vault, lambda: self.native("quit")
        )
        self.closed = True
        self.assert_offline()
        save(
            self.out / "offline-restoration-owner.json",
            {"owner": self.owner, "exited": True},
        )

    def assert_offline(self):
        if not self.closed or not self.owner:
            raise RuntimeError("The dedicated app has not stopped")
        registered(self.profile, self.vault)
        if profile_owners(Path(self.owner["executable"]).resolve(), self.profile):
            raise RuntimeError("An Obsidian process still owns the dedicated profile")

    def external_edit(self, before, after):
        later = self.vault / self.scope / "14" / "Later.md"
        if later.is_symlink() or self.vault not in later.resolve().parents:
            raise RuntimeError("Refusing to edit a fixture outside this transaction")
        original = later.read_bytes()
        first, second = before.encode(), after.encode()
        if original.count(first) != 1:
            raise RuntimeError("Unexpected external blocker fixture")
        later.write_bytes(original.replace(first, second, 1))
        return {
            "path": str(later.relative_to(self.vault)),
            "before": original.decode(),
            "after": later.read_text(),
        }

    def ui(self):
        self.monitor("authorRecipes", "authorship-phase.json")
        errors = []

        def independent(operation, result):
            try:
                self.monitor(operation, result)
            except RuntimeError as error:
                if self.stopped or self.phase_result or self.unacknowledged:
                    raise
                errors.append(str(error))
                print("Independent check failed", operation, error, flush=True)

        independent("exerciseRecipes", "exercise-phase.json")
        independent("interactionChecks", "interaction-phase.json")
        self.monitor("beforeReload", "before-reload-phase.json")
        self.native("beforeReloadOwner")
        print(
            "Reload",
            self.change("plugin:reload", lambda: cli("plugin:reload", "id=" + PLUGIN)),
            flush=True,
        )
        self.native("afterReloadOwner")
        independent("afterReload", "after-reload-phase.json")
        save(
            self.out / "external-edit.json",
            self.external_edit("2024-03-03", "2024-03-08"),
        )
        self.monitor("liveDependency", "live-dependency-phase.json")
        self.capture_logs("before-quit")
        self.check_logs("before", "before-quit")
        old = json.loads(self.native("identity"))
        self.exe = Path(old["executable"]).resolve()
        if not self.exe.is_file():
            raise RuntimeError("Missing dedicated host executable for reopen")
        registered(self.profile, self.vault)
        self.unacknowledged = "quit for offline edit"
        returned = json.loads(self.native("quit"))
        if returned["pid"] != old["pid"]:
            raise RuntimeError("Obsidian process identity changed before quit")
        if not wait_for_exit(old["pid"], 45):
            raise RuntimeError("Dedicated Obsidian process did not exit")
        self.closed = True
        self.assert_offline()
        self.unacknowledged = None
        auto = (
            self.vault / self.host["configDir"] / "plugins" / PLUGIN / "rules.json"
        )
        task = self.vault / self.scope / "14" / "Match.md"
        bytes_before = task.read_bytes()
        json_before = auto.read_bytes()
        if "2024-03-09" not in bytes_before.decode():
            raise RuntimeError("Unexpected initial offline dependency date")
        change = self.external_edit("2024-03-08", "2024-03-13")
        time.sleep(0.4)
        if bytes_before != task.read_bytes() or json_before != auto.read_bytes():
            raise RuntimeError(
                "Dependent or rule file changed while the dedicated host was closed"
            )
        save(
            self.out / "offline-edit.json",
            {
                "exitedPid": old["pid"],
                "processExitedBeforeEdit": True,
                "dependencyBeforeReopen": bytes_before.decode(),
                "automationSha256WhileClosed": digest(auto),
                "edit": change,
            },
        )
        new = self.reopen()
        self.measurement_window("reopen")
        if old["pid"] == new["pid"]:
            raise RuntimeError("Expected a new isolated Obsidian process")
        save(self.out / "reopen.json", {"previous": old, "reopened": new})
        print(cli("dev:debug", "on"), flush=True)
        self.capture_logs("reopened")
        self.monitor("offlineDependency", "offline-dependency-phase.json")
        self.capture_logs("after")
        self.check_logs("reopened", "after")
        if errors:
            raise RuntimeError("Native checks failed: " + "\n".join(errors))

    def owned_paths(self):
        config = Path(self.host["configDir"])
        plugin = config / "plugins" / PLUGIN
        names = [
            "main.js",
            "manifest.json",
            "data.json",
            "state.json",
            "automation.json",
            "automation.json.migrating",
            "rules.json",
            "rules.JSON",
        ]
        if self.cfg["css"]:
            names.append("styles.css")
        return [*(plugin / name for name in names), config / "workspace.json"]

    def restore_snapshot_files(self):
        # Last resort when the isolated host cannot execute its normal restoration.
        self.assert_offline()
        for relative in self.owned_paths():
            self.assert_offline()
            target = contained(self.vault, relative)
            original = self.original / relative
            if original.name in os.listdir(original.parent):
                shutil.copy2(original, target)
            elif target.name in os.listdir(target.parent):
                target.unlink()
        self.assert_offline()
        fixture = contained(self.vault, NAMESPACE)
        if fixture.is_dir():
            shutil.rmtree(fixture)

    def restore(self, passed):
        errors = []

        def attempt(label, call):
            try:
                call()
                return True
            except Exception as error:
                errors.append(label + ": " + str(error))
                return False

        unsafe = self.unacknowledged is not None or self.phase_result is not None
        if not passed and not self.closed and not unsafe:
            attempt("failure diagnostic capture", lambda: self.capture_logs("failure"))
        restored = not self.install_attempted
        if self.install_attempted:
            if not self.closed and not unsafe:
                restored = attempt(
                    "restore original plugin and layout",
                    lambda: print("Restoration", self.native("restore"), flush=True),
                )
            if not restored:
                stopped = attempt(
                    "confirm isolated process exit",
                    self.assert_offline if self.closed else self.stop_for_restoration,
                )
                if stopped and attempt(
                    "restore owned disk files offline", self.restore_snapshot_files
                ):
                    if attempt("reopen restored original plugin", self.reopen):
                        restored = attempt(
                            "reattach restored layout", lambda: self.native("restore")
                        )
        if not self.closed and not self.host["debugger"]:
            attempt(
                "restore debugger state",
                lambda: print(cli("dev:debug", "off"), flush=True),
            )

        layout = Path(self.host["configDir"]) / "workspace.json"

        def restore_layout_bytes():
            current = contained(self.vault, layout)
            original = self.original / layout
            if (
                current.is_file()
                and original.is_file()
                and json.loads(current.read_bytes())
                == json.loads(original.read_bytes())
            ):
                shutil.copy2(original, current)

        if restored:
            attempt("restore layout bytes", restore_layout_bytes)
        if not self.closed and (self.install_attempted or self.measurement_requested):
            attempt("restore dedicated window", self.restore_window)
        returned = inventory(self.vault)
        changed = sorted(
            k
            for k in set(self.expected) | set(returned)
            if self.expected.get(k) != returned.get(k)
        )
        proof = {
            "originalFiles": sum(x[0] == "file" for x in self.expected.values()),
            "originalEntries": len(self.expected),
            "different": changed,
            "verified": not changed,
        }
        if errors:
            proof["cleanupErrors"] = errors
        save(self.out / "restoration.json", proof)
        print("Full-vault comparison", proof, flush=True)
        save(
            self.out / "verification.json",
            {
                "passed": passed and not changed and not errors,
                "bundleSha256": self.cfg["bundle"],
                "cssSha256": self.cfg["css"],
                "protocolSha256": self.cfg["protocol"],
                "restoration": proof,
            },
        )
        if changed or errors:
            raise RuntimeError(
                "Check restoration.json and the complete original backup at "
                + str(self.original)
            )

    def run(self):
        print("Host", self.native("identify"), flush=True)
        self.host = json.loads((self.temp / "host.json").read_bytes())
        self.owner = self.host["process"]
        self.exe = Path(self.owner["executable"]).resolve()
        self.manager = managed_window.capture(self.owner["pid"])
        save(
            self.out / "window-original.json",
            {"native": self.host["window"], "manager": self.manager},
        )
        for relative in self.owned_paths():
            contained(self.vault, relative)
        signal.signal(signal.SIGINT, self.cancel)
        signal.signal(signal.SIGTERM, self.cancel)
        passed = False
        try:
            self.measurement_window("initial")
            if not self.host["debugger"]:
                print(cli("dev:debug", "on"), flush=True)
            self.capture_logs("before")
            self.install_attempted = True
            print(
                "Candidate",
                self.change("install", lambda: self.native("install")),
                flush=True,
            )
            if self.args.ui:
                self.ui()
            elif self.args.performance:
                self.monitor("start", "rules-performance.json", 3600)
                self.capture_logs("after")
                self.check_logs("before", "after")
            else:
                result = self.monitor("start", "summary.json")
                if result["commands"] or any(
                    not row["passed"] for row in result["results"]
                ):
                    raise RuntimeError("Matrix failed or a command runtime was created")
                self.capture_logs("after")
                self.check_logs("before", "after")
            passed = True
        finally:
            self.restore(passed)


if __name__ == "__main__":
    options = parse_args()
    with exclusive_vault(options.vault):
        Transaction(options).run()
