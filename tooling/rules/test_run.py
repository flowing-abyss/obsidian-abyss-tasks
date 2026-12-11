"""Exercise the transaction's failure paths without opening Obsidian or touching a real vault."""

import json
from pathlib import Path
import shutil
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import managed_window
from processes import stop_exclusive
from run import (
    NAMESPACE,
    PLUGIN,
    Transaction,
    contained,
    exclusive_vault,
    inventory,
    registered,
)


class TransactionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.vault = self.root / "dev-vault-tasks"
        self.vault.mkdir()
        self.profile = self.root / "Profile"
        self.profile.mkdir()

    def test_refuses_shared_profile(self):
        config = self.profile / "obsidian.json"
        config.write_text(
            json.dumps(
                {
                    "vaults": {
                        "dev": {"path": str(self.vault)},
                        "other": {"path": str(self.root / "other")},
                    }
                }
            )
        )
        with self.assertRaises(ValueError):
            registered(self.profile, self.vault)

    def test_refuses_linked_source_or_concurrent_transaction(self):
        (self.vault / "linked").symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            contained(self.vault, "linked/another-note.md")
        with exclusive_vault(self.vault):
            with self.assertRaises(RuntimeError):
                with exclusive_vault(self.vault):
                    self.fail("Duplicate transaction acquired an active vault")
        with exclusive_vault(self.vault):
            pass

    def make_transaction(self):
        t = Transaction.__new__(Transaction)
        t.vault = self.vault
        t.profile = self.profile
        (self.profile / "obsidian.json").write_text(
            json.dumps({"vaults": {"dev": {"path": str(self.vault)}}})
        )
        t.owner = {
            "pid": 4567,
            "executable": str(Path(__file__).resolve()),
            "profile": str(t.profile),
            "vault": str(t.vault),
        }
        t.restore_window = Mock()
        t.measurement_requested = False
        t.phase_result = None
        t.unacknowledged = None
        t.stopped = False
        t.args = SimpleNamespace(ui=False)

        t.temp = self.root / "temp"
        t.temp.mkdir()
        t.out = self.root / "out"
        t.out.mkdir()
        t.host = {"configDir": ".obsidian", "debugger": True}
        t.cfg = {
            "css": "candidate-css",
            "bundle": "candidate-js",
            "protocol": "harness",
        }
        t.install_attempted = True
        t.closed = False
        installed = self.vault / ".obsidian" / "plugins" / PLUGIN
        installed.mkdir(parents=True)
        (installed / "main.js").write_bytes(b"original installed build")
        (installed / "styles.css").write_bytes(b"original css")
        (self.vault / ".obsidian" / "workspace.json").write_text(
            '{"left": 0, "right": 1}\n'
        )
        (self.vault / "unrelated.md").write_bytes(b"previous user data")
        t.original = t.temp / "original"
        shutil.copytree(t.vault, t.original)
        t.expected = inventory(t.original)
        return t, installed

    def test_logging_failure_still_restores_native_owner_and_compares_every_byte(self):
        t, _ = self.make_transaction()
        t.capture_logs = Mock(side_effect=RuntimeError("debugger gone"))
        t.native = Mock(return_value="restored")
        (self.vault / ".obsidian" / "workspace.json").write_text(
            '{"right": 1, "left": 0}\n'
        )
        with self.assertRaises(RuntimeError):
            t.restore(False)
        t.native.assert_called_once_with("restore")
        self.assertEqual(inventory(self.vault), t.expected)
        proof = json.loads((t.out / "restoration.json").read_bytes())
        self.assertTrue(proof["verified"])
        self.assertIn("debugger gone", proof["cleanupErrors"][0])

    def test_failed_native_restore_recovers_only_owned_files(self):
        t, installed = self.make_transaction()
        t.capture_logs = Mock()
        t.native = Mock(side_effect=[RuntimeError("lost renderer"), "reattached"])
        t.reopen = Mock(side_effect=lambda: setattr(t, "closed", False))
        self.addCleanup(patch.stopall)
        stopped = patch("run.stop_exclusive").start()
        patch("run.profile_owners", return_value=set()).start()
        (installed / "main.js").write_bytes(b"candidate")
        (installed / "automation.json").write_bytes(b"generated")
        (installed / "rules.json").write_bytes(b"generated candidate")
        (installed / "automation.json.migrating").write_bytes(b"held source")
        fixture = self.vault / NAMESPACE
        fixture.mkdir()
        (fixture / "note.md").write_bytes(b"QA note")
        (self.vault / "unrelated.md").write_bytes(b"concurrent user edit")
        with self.assertRaises(RuntimeError):
            t.restore(False)
        stopped.assert_called_once()
        self.assertEqual(t.native.call_count, 2)
        self.assertEqual(
            (installed / "main.js").read_bytes(), b"original installed build"
        )
        self.assertFalse((installed / "automation.json").exists())
        self.assertFalse((installed / "rules.json").exists())
        self.assertFalse((installed / "automation.json.migrating").exists())
        self.assertFalse(fixture.exists())
        self.assertEqual(
            (self.vault / "unrelated.md").read_bytes(), b"concurrent user edit"
        )
        self.assertEqual(
            json.loads((t.out / "restoration.json").read_bytes())["different"],
            ["unrelated.md"],
        )

    def test_refused_shutdown_preserves_live_files_and_fixture(self):
        t, installed = self.make_transaction()
        t.native = Mock(side_effect=RuntimeError("renderer unavailable"))
        t.capture_logs = Mock()
        t.stop_for_restoration = Mock(
            side_effect=RuntimeError("cannot confirm process exit")
        )
        (installed / "main.js").write_bytes(b"live candidate")
        fixture = self.vault / NAMESPACE
        fixture.mkdir()
        (fixture / "proof.md").write_bytes(b"unsaved work")
        before = inventory(self.vault)
        with self.assertRaises(RuntimeError):
            t.restore(False)
        self.assertEqual(inventory(self.vault), before)

    def test_live_or_restarted_profile_cannot_enter_offline_disk_recovery(self):
        t, installed = self.make_transaction()
        (installed / "main.js").write_bytes(b"live")
        with self.assertRaisesRegex(RuntimeError, "has not stopped"):
            t.restore_snapshot_files()
        t.closed = True
        with patch("run.profile_owners", return_value={12345}):
            with self.assertRaisesRegex(RuntimeError, "still owns"):
                t.restore_snapshot_files()
        self.assertEqual((installed / "main.js").read_bytes(), b"live")

    def test_process_termination_requires_the_original_pid_and_profile(self):
        t, _ = self.make_transaction()
        quit_native = Mock()
        with patch("processes.profile_owners", return_value={9234}), patch(
            "processes.os.kill"
        ) as kill:
            with self.assertRaisesRegex(RuntimeError, "ownership"):
                stop_exclusive(t.owner, t.profile, t.vault, quit_native)
            kill.assert_not_called()
            quit_native.assert_not_called()

    def test_interrupted_phase_must_stop_exact_owner_even_if_runtime_appears_idle(self):
        t, installed = self.make_transaction()
        t.native = Mock(return_value="started")
        with patch("run.time.sleep"), self.assertRaisesRegex(RuntimeError, "timed out"):
            t.monitor("authorRecipes", "unfinished.json", timeout=0)
        t.native.reset_mock()
        # A normal restore would reply successfully while the independent renderer script can still create notes.
        t.native.return_value = "restored"
        t.stop_for_restoration = Mock(side_effect=RuntimeError("PID still active"))
        t.capture_logs = Mock()
        (installed / "main.js").write_bytes(b"live JS phase")
        before = inventory(self.vault)
        with self.assertRaises(RuntimeError):
            t.restore(False)
        t.stop_for_restoration.assert_called_once()
        t.native.assert_not_called()
        self.assertEqual(inventory(self.vault), before)

    def test_acknowledged_cancel_can_restore_live_after_its_terminal_marker(self):
        t, _ = self.make_transaction()
        result = t.out / "finished.json"
        t.native = Mock(return_value="started")
        with patch(
            "run.time.sleep",
            side_effect=lambda _: result.write_text('{"passed":false}'),
        ), self.assertRaisesRegex(RuntimeError, "timed out"):
            t.monitor("phase", result.name, timeout=0)
        self.assertIsNone(t.phase_result)
        t.native.reset_mock()
        t.stop_for_restoration = Mock()
        t.capture_logs = Mock()
        t.restore(False)
        t.stop_for_restoration.assert_not_called()
        t.native.assert_called_once_with("restore")

    def test_unacknowledged_phase_restores_offline_then_reopens_original(self):
        t, installed = self.make_transaction()
        t.phase_result = t.out / "unfinished.json"
        (installed / "main.js").write_bytes(b"candidate")
        steps = []

        def stop():
            steps.append("exit")
            t.closed = True

        def reopen():
            self.assertEqual(
                (installed / "main.js").read_bytes(), b"original installed build"
            )
            steps.append("reopen")
            t.closed = False

        t.stop_for_restoration = Mock(side_effect=stop)
        t.reopen = Mock(side_effect=reopen)
        t.capture_logs = Mock()
        t.native = Mock(side_effect=lambda op: steps.append(op))
        with patch("run.profile_owners", return_value=set()):
            t.restore(False)
        self.assertEqual(steps, ["exit", "reopen", "restore"])

    def test_records_original_native_and_managed_state_before_measuring(self):
        t, _ = self.make_transaction()
        before = {
            "maximized": False,
            "focused": False,
            "bounds": {"x": 1709, "y": 1075, "width": 1710, "height": 1072},
        }
        owner = t.owner
        native = {**t.host, "process": owner, "window": before}
        manager = {
            "workspace": "previous workspace",
            "dedicated": {"window-id": 41},
            "focused": {"window-id": 42},
        }
        steps = []

        def identify(op):
            self.assertEqual(op, "identify")
            steps.append("identify")
            (t.temp / "host.json").write_text(json.dumps(native))
            return "identified"

        def prepare(stage):
            steps.append(stage)
            self.assertEqual(
                json.loads((t.out / "window-original.json").read_bytes()),
                {"native": before, "manager": manager},
            )
            raise RuntimeError("stopped the fixture after the measurement precondition")

        t.native = Mock(side_effect=identify)
        t.measurement_window = Mock(side_effect=prepare)
        t.restore = Mock()
        with patch("run.managed_window.capture", return_value=manager), patch(
            "run.signal.signal"
        ), self.assertRaisesRegex(RuntimeError, "measurement precondition"):
            t.run()
        self.assertEqual(steps, ["identify", "initial"])

    def test_managed_placement_compares_reopened_identity_and_prior_background_focus(
        self,
    ):
        original = {
            "window-id": 52,
            "app-pid": 101,
            "workspace": "0",
            "window-layout": "h_accordion",
        }
        reopened = {**original, "window-id": 62, "app-pid": 202}
        other = {**original, "window-id": 71, "app-pid": 303}

        def state(ours, focused):
            return {"dedicated": ours, "focused": focused, "workspace": "0"}

        self.assertEqual(
            managed_window.comparable(state(original, original)),
            managed_window.comparable(state(reopened, reopened)),
        )
        self.assertNotEqual(
            managed_window.comparable(state(original, other)),
            managed_window.comparable(state(reopened, reopened)),
        )
        self.assertNotEqual(
            managed_window.comparable(state(original, other)),
            managed_window.comparable(state({**reopened, "workspace": "9"}, other)),
        )
        with patch(
            "managed_window.windows", return_value=[{**other, "app-pid": 808}]
        ), patch("managed_window.aero") as aero:
            with self.assertRaisesRegex(RuntimeError, "originally focused window"):
                managed_window.restore_focus(202, state(original, other))
            aero.assert_not_called()
