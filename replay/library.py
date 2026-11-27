"""录像库索引：把磁盘目录转换成前端需要的结构化数据。

设计原则：
    - 只做只读扫描，绝不修改、移动、删除用户素材。
    - 按天懒加载：进入某一天的视图时才扫描当天 24 个小时目录。
    - 所有对外暴露的路径都经过"格式白名单 + resolve 后父目录校验"双重检查，
      杜绝目录穿越。
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from .naming import (
    DEFAULT_CLIP_SECONDS,
    format_hour_label,
    format_mac,
    hour_dir_to_epoch,
    is_mac_name,
    parse_clip_filename,
    parse_hour_dir,
)


class LibraryError(Exception):
    """录像库相关的业务错误，由 API 层转换为 4xx 响应。"""


@dataclass(frozen=True)
class Device:
    """一台摄像头设备（一个 MAC 目录）。"""

    mac: str
    path: Path

    @property
    def display_name(self) -> str:
        return format_mac(self.mac)


def _as_dir(path: Path) -> Path:
    """校验路径为存在的目录，返回 resolved 形式。"""
    try:
        resolved = path.expanduser().resolve(strict=True)
    except (OSError, RuntimeError) as exc:
        raise LibraryError(f"路径无法访问：{path}") from exc
    if not resolved.is_dir():
        raise LibraryError(f"不是目录：{path}")
    return resolved


def _check_name(kind: str, name: str, validator) -> str:
    """校验单层目录/文件名，失败抛出 LibraryError。"""
    if not name:
        raise LibraryError(f"缺少参数：{kind}")
    if "/" in name or "\\" in name or name in (".", ".."):
        raise LibraryError(f"非法的 {kind}：{name}")
    if not validator(name):
        raise LibraryError(f"非法的 {kind}：{name}")
    return name


# ---------------------------------------------------------------- 路径校验


def ensure_root(path: str) -> Path:
    """校验录像根目录并返回 resolved 路径。"""
    if not path:
        raise LibraryError("未指定录像根目录")
    return _as_dir(Path(path))


# ---------------------------------------------------------------- 根目录识别


def list_devices(root_path: Path) -> list[Device]:
    """列出根目录下的所有摄像头设备。

    兼容两种情况：
        1. 用户选的是 xiaomi_camera_videos 根目录 -> 扫描其中形如 MAC 的子目录；
        2. 用户直接选了某个 MAC 目录 -> 把它自身当作唯一设备。
    """
    devices: list[Device] = []

    try:
        entries = list(os.scandir(root_path))
    except OSError as exc:
        raise LibraryError(f"目录无法读取：{root_path}") from exc

    for entry in entries:
        if entry.is_dir(follow_symlinks=False) and is_mac_name(entry.name):
            devices.append(Device(entry.name, Path(entry.path)))

    if not devices and is_mac_name(root_path.name):
        devices.append(Device(root_path.name, root_path))

    devices.sort(key=lambda d: d.mac)
    return devices


def effective_root(root_path: Path) -> Path:
    """如果用户直接选了某个 MAC 目录，返回其父目录，便于前端统一展示。"""
    if is_mac_name(root_path.name) and not list_devices(root_path):
        return root_path.parent
    return root_path


def ensure_device(root_path: Path, mac: str) -> Device:
    """按 MAC 取出设备；兼容用户把 MAC 目录本身当作根目录的情况。"""
    _check_name("设备", mac, is_mac_name)

    if root_path.name.upper() == mac.upper():
        return Device(root_path.name, root_path)

    device_path = root_path / mac
    if not device_path.is_dir():
        # 大小写不敏感文件系统上可能大小写不一致，做一次实际目录查找兜底。
        for candidate in list_devices(root_path):
            if candidate.mac.upper() == mac.upper():
                return candidate
        raise LibraryError(f"设备不存在：{mac}")

    return Device(device_path.name, device_path)


# ---------------------------------------------------------------- 设备内索引


def _iter_hour_dirs(device: Device):
    """遍历设备目录下的合法小时目录，产出 (hour_name, path)。"""
    try:
        entries = list(os.scandir(device.path))
    except OSError as exc:
        raise LibraryError(f"设备目录无法读取：{device.path}") from exc

    for entry in entries:
        if not entry.is_dir():
            continue
        if parse_hour_dir(entry.name) is None:
            continue
        yield entry.name, Path(entry.path)


def list_days(device: Device) -> list[dict]:
    """列出设备下所有有录像的日期及其小时，按时间倒序。"""
    by_day: dict[str, list[str]] = {}
    for hour_name, _path in _iter_hour_dirs(device):
        hour = hour_name[8:10]
        by_day.setdefault(hour_name[:8], []).append(hour)

    days = [
        {"day": day, "hours": sorted(hours)}
        for day, hours in sorted(by_day.items(), reverse=True)
    ]
    return days


def list_clips(device: Device, day: str) -> list[dict]:
    """列出设备某一天（YYYYMMDD）的全部片段，按时间升序。

    同时返回当天的"覆盖区间"，便于前端直接把片段铺到时间轴上。
    """
    _check_name("日期", day, lambda s: s.isdigit() and len(s) == 8)
    try:
        date_prefix = f"{day[0:4]}-{day[4:6]}-{day[6:8]}"
        day_start = hour_dir_to_epoch(day + "00")
    except ValueError as exc:
        raise LibraryError(f"非法日期：{day}") from exc

    clips: list[dict] = []
    for hour_offset in range(24):
        hour_name = f"{day}{hour_offset:02d}"
        hour_dir = device.path / hour_name
        if not hour_dir.is_dir():
            continue

        hour_epoch = hour_dir_to_epoch(hour_name)
        if hour_epoch is None:
            continue

        try:
            entries = list(os.scandir(hour_dir))
        except OSError:
            # 单个小时目录读取失败不影响整体浏览。
            continue

        for entry in entries:
            if not entry.is_file():
                continue
            info = parse_clip_filename(entry.name)
            if info is None:
                continue
            try:
                size = entry.stat().st_size
            except OSError:
                size = 0
            clips.append(
                {
                    "file": entry.name,
                    "epoch": info.epoch,
                    "offset": info.offset_seconds,
                    "hour": hour_name,
                    "size": size,
                    "duration": DEFAULT_CLIP_SECONDS,
                }
            )

    clips.sort(key=lambda c: c["epoch"])

    # 去掉完全重复的文件（同一片段被重复拷贝的极端情况），保留先出现的。
    unique: list[dict] = []
    seen: set[str] = set()
    for clip in clips:
        key = f"{clip['hour']}/{clip['file']}"
        if key in seen:
            continue
        seen.add(key)
        unique.append(clip)

    return unique


def build_day_summary(device: Device, day: str, clips: list[dict]) -> dict:
    """给当天的片段集合补充时间轴需要的元信息。"""
    hours = sorted({c["hour"][8:10] for c in clips})
    hour_details = []
    for hour in hours:
        hour_name = f"{day}{hour}"
        hour_clips = [c for c in clips if c["hour"] == hour_name]
        hour_details.append(
            {
                "hour": hour,
                "dir": hour_name,
                "label": format_hour_label(hour_name),
                "start": hour_dir_to_epoch(hour_name),
                "count": len(hour_clips),
                "firstEpoch": hour_clips[0]["epoch"] if hour_clips else None,
                "lastEpoch": hour_clips[-1]["epoch"] if hour_clips else None,
            }
        )

    return {
        "day": day,
        "hours": hour_details,
        "clips": clips,
        "startEpoch": hour_dir_to_epoch(f"{day}00"),
        "endEpoch": hour_dir_to_epoch(f"{day}00") + 86400,
    }


# ---------------------------------------------------------------- 媒体文件


def resolve_clip_path(device: Device, hour: str, file_name: str) -> Path:
    """把 (小时目录, 文件名) 解析成可读的绝对路径。"""
    _check_name("小时目录", hour, lambda s: parse_hour_dir(s) is not None)
    _check_name("文件名", file_name, lambda s: parse_clip_filename(s) is not None)

    hour_dir = device.path / hour
    if not hour_dir.is_dir():
        raise LibraryError(f"小时目录不存在：{hour}")

    clip_path = hour_dir / file_name
    if not clip_path.is_file():
        raise LibraryError(f"片段不存在：{file_name}")

    hour_resolved = hour_dir.resolve()
    if clip_path.resolve().parent != hour_resolved:
        raise LibraryError("非法片段路径")

    return clip_path
