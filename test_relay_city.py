import unittest

from relay_offline import Mission


class MissionControlsTests(unittest.TestCase):
    def test_running_mission_cannot_be_replaced_or_retried(self):
        mission = Mission()
        mission.set_state(phase="warming")
        before = mission.snapshot()
        for action, data in (("select", {"mission": "expiry"}), ("retry", {})):
            with self.assertRaises(ValueError):
                mission.action(action, data)
            self.assertEqual(mission.snapshot(), before)

    def test_only_the_current_incident_control_can_arm_a_ready_mission(self):
        for selected, allowed, wrong in (("outage", "crash", "burst"), ("expiry", "burst", "crash")):
            with self.subTest(mission=selected):
                mission = Mission()
                mission.action("select", {"mission": selected})
                mission.set_state(phase="ready")
                with self.assertRaises(ValueError):
                    mission.action(wrong, {})
                self.assertFalse(mission.crash.is_set())
                mission.action(allowed, {})
                self.assertEqual(mission.snapshot()["phase"], "armed")
                self.assertTrue(mission.crash.is_set())
                with self.assertRaises(ValueError):
                    mission.action(allowed, {})

    def test_retry_clears_previous_run_results(self):
        mission = Mission()
        mission.action("select", {"mission": "outage"})
        previous_run = mission.snapshot()["run"]
        mission.set_state(phase="complete", samples=[{"second": 1, "origin": 3}],
                          routes=[{"key": "obj0"}], served=60, errors=1,
                          staged=["obj0"], prep_requests=91, result={"origin": 3}, crash_at=0)
        mission.action("retry", {})
        fresh = mission.snapshot()
        self.assertEqual((fresh["mission"], fresh["phase"], fresh["run"]),
                         ("outage", "briefing", previous_run + 1))
        self.assertEqual((fresh["served"], fresh["errors"], fresh["prep_requests"]), (0, 0, 0))
        self.assertEqual((fresh["samples"], fresh["routes"], fresh["staged"]), ([], [], []))
        self.assertIsNone(fresh["result"])
        self.assertIsNone(fresh["crash_at"])
