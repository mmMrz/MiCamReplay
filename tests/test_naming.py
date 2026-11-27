"""文件名解析单元测试。

用真实素材中观察到的样本做断言，防止解析规则被改错。
"""

from __future__ import annotations

import sys
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from replay.naming import (  # noqa: E402
    CST,
    format_hour_label,
    format_mac,
    hour_dir_to_epoch,
    is_mac_name,
    parse_clip_filename,
    parse_hour_dir,
)


class ClipNameTests(unittest.TestCase):
    def test_real_sample(self):
        info = parse_clip_filename("09M08S_1789402148.mp4")
        self.assertIsNotNone(info)
        assert info is not None
        self.assertEqual(info.epoch, 1789402148)
        self.assertEqual(info.offset_seconds, 9 * 60 + 8)
        self.assertEqual(info.minutes_part, 9)
        self.assertEqual(info.seconds_part, 8)

    def test_offset_matches_epoch(self):
        """前缀偏移 + 小时起点 应当等于文件里的 EPOCH。"""
        hour_start = hour_dir_to_epoch("2026091500")
        self.assertEqual(hour_start, 1789401600)

        info = parse_clip_filename("00M50S_1789401650.mp4")
        assert info is not None
        self.assertEqual(hour_start + info.offset_seconds, info.epoch)

    def test_zero_second_prefix(self):
        info = parse_clip_filename("35M00S_1789415406.mp4")
        assert info is not None
        self.assertEqual(info.offset_seconds, 35 * 60)

    def test_reject_invalid(self):
        for name in (
            "",
            "abc.mp4",
            "09M08S.mp4",
            "09M08S_1789402148.avi",
            "99M99S_1789402148.mp4",
            "09M08S_1789402148.mp4.tmp",
            "../09M08S_1789402148.mp4",
        ):
            self.assertIsNone(parse_clip_filename(name), name)

    def test_case_insensitive_extension(self):
        self.assertIsNotNone(parse_clip_filename("00M00S_1789401600.MP4"))


class HourDirTests(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(parse_hour_dir("2026091500"), datetime(2026, 9, 15, 0, tzinfo=CST))
        self.assertEqual(parse_hour_dir("2026091523"), datetime(2026, 9, 15, 23, tzinfo=CST))

    def test_reject(self):
        for name in ("20260915", "20260915000", "2026131525", "2026131500", "abcd"):
            self.assertIsNone(parse_hour_dir(name), name)

    def test_label(self):
        self.assertEqual(format_hour_label("2026091523"), "2026-09-15 23:00 ~ 00:00")


class MacTests(unittest.TestCase):
    def test_valid(self):
        self.assertTrue(is_mac_name("78DF72155FC9"))
        self.assertTrue(is_mac_name("78df72155fc9"))

    def test_invalid(self):
        self.assertFalse(is_mac_name("78DF72155FC"))
        self.assertFalse(is_mac_name("ZZZZZZZZZZZZ"))
        self.assertFalse(is_mac_name("2026091500"))

    def test_format(self):
        self.assertEqual(format_mac("78DF72155FC9"), "78:DF:72:15:5F:C9")


if __name__ == "__main__":
    unittest.main()
