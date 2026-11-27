"""录像目录浏览：给前端"选择录像目录"面板准备数据。

浏览器拿不到原生文件夹对话框，所以由服务端列目录。这里只负责"看得见的东西"：
快速位置（用户目录 + 盘符）、最近使用、当前目录的子文件夹及其类型
（录像库 / 摄像头 / 普通目录）。真正的索引逻辑在 library.py。
"""

from __future__ import annotations

import os
import string
from pathlib import Path

from . import config
from .library import LibraryError
from .naming import is_mac_name, parse_hour_dir

MAX_ENTRIES = 400
MAX_RECENT = 6


def list_roots() -> list[dict]:
    """快速位置：用户目录 + 所有真实存在的盘符。"""
    roots: list[dict] = []
    try:
        home = str(Path.home())
        if Path(home).is_dir():
            roots.append({"name": "用户目录", "path": home, "kind": "home"})
    except (OSError, RuntimeError):
        pass

    for letter in string.ascii_uppercase:
        candidate = f"{letter}:\\"
        try:
            if Path(candidate).is_dir():
                roots.append({"name": f"{letter}: 盘", "path": candidate, "kind": "drive"})
        except OSError:
            continue
    return roots


def list_recent(limit: int = MAX_RECENT) -> list[str]:
    """最近用过的录像目录；已经不存在的直接过滤掉。"""
    items: list[str] = []
    for item in config.load_config().get("recentRoots", []):
        try:
            if Path(item).is_dir():
                items.append(item)
        except OSError:
            continue
        if len(items) >= limit:
            break
    return items


def _list_sub_dirs(path: Path) -> list[dict]:
    entries: list[dict] = []
    try:
        with os.scandir(path) as iterator:
            for entry in iterator:
                try:
                    if not entry.is_dir():
                        continue
                except OSError:
                    continue
                if entry.name.lower() == "xiaomi_camera_videos":
                    kind = "library"
                elif is_mac_name(entry.name):
                    kind = "device"
                else:
                    kind = "dir"
                entries.append(
                    {
                        "name": entry.name,
                        "path": str(path / entry.name),
                        "kind": kind,
                        "isDevice": kind == "device",
                    }
                )
    except OSError as exc:
        raise LibraryError(f"目录无法读取：{path}") from exc

    # 录像库/摄像头目录排前面，其余按名字排
    priority = {"library": 0, "device": 1, "dir": 2}
    entries.sort(key=lambda item: (priority[item["kind"]], item["name"].lower()))
    return entries[:MAX_ENTRIES]


def _looks_like_device(path: Path) -> bool:
    """目录名是 MAC，且下面至少有一个时间戳小时目录。"""
    if not is_mac_name(path.name):
        return False
    try:
        with os.scandir(path) as iterator:
            for entry in iterator:
                if entry.is_dir() and parse_hour_dir(entry.name) is not None:
                    return True
    except OSError:
        return False
    return False


def browse(raw_path: str) -> dict:
    """浏览某个目录；空路径表示"我的电脑"，只返回快速位置。"""
    roots = list_roots()
    recent = list_recent()

    if not raw_path:
        return {
            "path": "",
            "parent": None,
            "isRootCandidate": False,
            "isDevice": False,
            "hasLibrary": False,
            "entries": [],
            "roots": roots,
            "recent": recent,
        }

    target = Path(raw_path)
    if not target.is_dir():
        raise LibraryError(f"目录不存在或无法访问：{raw_path}")

    resolved = target.resolve()
    entries = _list_sub_dirs(resolved)
    parent = None if resolved.parent == resolved else str(resolved.parent)

    return {
        "path": str(resolved),
        "parent": parent,
        "isRootCandidate": any(item["kind"] == "device" for item in entries),
        "isDevice": _looks_like_device(resolved),
        "hasLibrary": any(item["kind"] == "library" for item in entries),
        "entries": entries,
        "roots": roots,
        "recent": recent,
    }
