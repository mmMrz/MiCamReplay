"""HTTP Range 解析测试。"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from replay.http_range import RangeNotSatisfiable, parse_range_header  # noqa: E402


class RangeHeaderTests(unittest.TestCase):
    def test_no_header(self):
        self.assertIsNone(parse_range_header(None, 1000))
        self.assertIsNone(parse_range_header("", 1000))

    def test_closed_range(self):
        self.assertEqual(parse_range_header("bytes=0-99", 1000), (0, 99))

    def test_open_ended(self):
        self.assertEqual(parse_range_header("bytes=500-", 1000), (500, 999))

    def test_suffix(self):
        self.assertEqual(parse_range_header("bytes=-100", 1000), (900, 999))

    def test_end_beyond_size_is_clamped(self):
        self.assertEqual(parse_range_header("bytes=100-9999", 1000), (100, 999))

    def test_out_of_bounds(self):
        with self.assertRaises(RangeNotSatisfiable):
            parse_range_header("bytes=1000-", 1000)
        with self.assertRaises(RangeNotSatisfiable):
            parse_range_header("bytes=2000-3000", 1000)

    def test_reversed_range(self):
        with self.assertRaises(RangeNotSatisfiable):
            parse_range_header("bytes=900-100", 1000)

    def test_suffix_zero(self):
        with self.assertRaises(RangeNotSatisfiable):
            parse_range_header("bytes=-0", 1000)

    def test_multi_range_falls_back_to_full(self):
        self.assertIsNone(parse_range_header("bytes=0-10,20-30", 1000))

    def test_garbage_ignored(self):
        for header in ("items=0-10", "bytes=abc", "bytes=", "bytes=-abc"):
            self.assertIsNone(parse_range_header(header, 1000), header)


if __name__ == "__main__":
    unittest.main()
