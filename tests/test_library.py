"""目录索引集成测试。

优先使用项目根目录下的真实素材（78DF72155FC9）；素材不存在时跳过。
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from replay import library  # noqa: E402

PROJECT_ROOT = Path(__file__).resolve().parents[2]
# 素材可能直接放在项目根，也可能放在 xiaomi_camera_videos 子目录下
SAMPLE_ROOT = (
    PROJECT_ROOT / "xiaomi_camera_videos"
    if (PROJECT_ROOT / "xiaomi_camera_videos").is_dir()
    else PROJECT_ROOT
)
SAMPLE_MAC = "78DF72155FC9"


@unittest.skipUnless((SAMPLE_ROOT / SAMPLE_MAC).is_dir(), "缺少真实素材目录")
class LibraryIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = library.ensure_root(str(SAMPLE_ROOT))
        devices = library.list_devices(cls.root)
        cls.devices = devices
        cls.device = library.ensure_device(cls.root, SAMPLE_MAC)

    def test_detect_devices(self):
        self.assertGreaterEqual(len(self.devices), 1)
        self.assertIn(SAMPLE_MAC, [d.mac for d in self.devices])

    def test_device_accepts_its_own_path_as_root(self):
        device = library.ensure_device(self.root / SAMPLE_MAC, SAMPLE_MAC)
        self.assertEqual(device.path.name, SAMPLE_MAC)

    def test_days(self):
        days = library.list_days(self.device)
        self.assertTrue(days)
        day = days[0]
        self.assertEqual(day["day"], "20260915")
        self.assertEqual(day["hours"][0], "00")
        self.assertGreaterEqual(len(day["hours"]), 3)

    def test_clips_are_sorted_and_parseable(self):
        clips = library.list_clips(self.device, "20260915")
        self.assertGreater(len(clips), 200)
        self.assertEqual(clips, sorted(clips, key=lambda c: c["epoch"]))
        for clip in clips:
            self.assertTrue(clip["file"].endswith(".mp4"))
            self.assertEqual(clip["duration"], 60)
            self.assertGreater(clip["epoch"], 0)

    def test_clip_epoch_belongs_to_its_hour(self):
        clips = library.list_clips(self.device, "20260915")
        for clip in clips:
            hour_start = lib_hour_start(clip["hour"])
            self.assertGreaterEqual(clip["epoch"], hour_start)
            self.assertLess(clip["epoch"], hour_start + 3600)

    def test_resolve_clip_path(self):
        clips = library.list_clips(self.device, "20260915")
        clip = clips[0]
        path = library.resolve_clip_path(self.device, clip["hour"], clip["file"])
        self.assertTrue(path.is_file())

    def test_reject_path_traversal(self):
        with self.assertRaises(library.LibraryError):
            library.resolve_clip_path(
                self.device, "2026091500", "../2026091500/00M50S_1789401650.mp4"
            )
        with self.assertRaises(library.LibraryError):
            library.ensure_device(self.root, "../etc")
        with self.assertRaises(library.LibraryError):
            library.resolve_clip_path(self.device, "../../", "00M50S_1789401650.mp4")

    def test_day_summary(self):
        clips = library.list_clips(self.device, "20260915")
        summary = library.build_day_summary(self.device, "20260915", clips)
        self.assertEqual(summary["day"], "20260915")
        self.assertEqual(summary["endEpoch"] - summary["startEpoch"], 86400)
        self.assertTrue(summary["hours"])
        self.assertEqual(sum(clip["count"] for clip in summary["hours"]), len(clips))


def lib_hour_start(hour_name: str) -> int:
    from replay.naming import hour_dir_to_epoch

    return hour_dir_to_epoch(hour_name)


if __name__ == "__main__":
    unittest.main()
