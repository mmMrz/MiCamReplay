"""小米摄像头录像命名解析。

小米摄像头写入存储的目录结构（已由真实素材验证）：

    <root>/<MAC>/<YYYYMMDDHH>/<MM>M<SS>S_<EPOCH>.mp4

其中：
    - <MAC>        12 位十六进制（摄像头 MAC，无分隔符）
    - <YYYYMMDDHH> 该小时的时间戳目录，按 UTC+8 墙上时间
    - <MM>M<SS>S   该片段相对本小时起点的分/秒偏移，仅用于显示
    - <EPOCH>      片段开始录制的 Unix 秒级时间戳（UTC），是权威时间来源

文件名前缀与 EPOCH 表达同一时刻，但片段间隔存在 60~70 秒波动，
因此时间轴必须以 EPOCH 为准，前缀不可用来推算全局时间。

本模块是纯函数模块：不做任何文件 IO，便于单元测试。
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

# 录像时间按北京时间（UTC+8）解释。摄像头本身不做时区转换，
# 存储的 EPOCH 与该时区的墙上时间一一对应。
CST = timezone(timedelta(hours=8))

# 每个片段的标称时长（实测为 60 秒整）。
DEFAULT_CLIP_SECONDS = 60

# 一段录像在某小时内理论上的片段数量上限（含容差，用于异常检测）。
MAX_CLIPS_PER_HOUR = 90

_CLIP_RE = re.compile(r"^(\d{1,3})M(\d{1,2})S_(\d{10})\.mp4$", re.IGNORECASE)
_HOUR_DIR_RE = re.compile(r"^(\d{10})$")
_MAC_RE = re.compile(r"^[0-9A-Fa-f]{12}$")


@dataclass(frozen=True)
class ClipInfo:
    """一个录像片段的解析结果。"""

    file_name: str
    epoch: int          # 片段开始的 Unix 秒级时间戳（权威时间）
    offset_seconds: int # 文件名前缀表达的、相对本小时起点的秒偏移
    minutes_part: int   # 文件名前缀的分钟部分（原样保留，便于排查）
    seconds_part: int   # 文件名前缀的秒部分

    @property
    def start_local(self) -> datetime:
        return epoch_to_local(self.epoch)

    @property
    def end_epoch(self) -> int:
        return self.epoch + DEFAULT_CLIP_SECONDS

    @property
    def date_key(self) -> str:
        """所属日期，格式 YYYYMMDD。"""
        return self.start_local.strftime("%Y%m%d")

    @property
    def hour_key(self) -> str:
        """所属小时目录名，格式 YYYYMMDDHH。"""
        return self.start_local.strftime("%Y%m%d%H")


def parse_clip_filename(file_name: str) -> ClipInfo | None:
    """解析片段文件名，不符合小米命名规则时返回 None。

    示例: "09M08S_1789402148.mp4" -> ClipInfo(epoch=1789402148, ...)
    """
    match = _CLIP_RE.match(file_name)
    if not match:
        return None

    minutes = int(match.group(1))
    seconds = int(match.group(2))
    epoch = int(match.group(3))

    # 分钟/秒超出合理范围说明文件被改过名或来自其他设备，按无效处理。
    if minutes > 59 or seconds > 59:
        return None
    if epoch <= 0:
        return None

    return ClipInfo(
        file_name=file_name,
        epoch=epoch,
        offset_seconds=minutes * 60 + seconds,
        minutes_part=minutes,
        seconds_part=seconds,
    )


def is_clip_filename(file_name: str) -> bool:
    """仅判断是否为合法片段文件名。"""
    return parse_clip_filename(file_name) is not None


def parse_hour_dir(dir_name: str) -> datetime | None:
    """解析小时目录名 YYYYMMDDHH，返回北京时间 datetime；非法返回 None。"""
    if not _HOUR_DIR_RE.match(dir_name):
        return None
    try:
        return datetime(
            int(dir_name[0:4]),
            int(dir_name[4:6]),
            int(dir_name[6:8]),
            int(dir_name[8:10]),
            tzinfo=CST,
        )
    except ValueError:
        return None


def hour_dir_to_epoch(dir_name: str) -> int | None:
    """小时目录名 -> 该小时起始的 EPOCH 秒。"""
    dt = parse_hour_dir(dir_name)
    return None if dt is None else int(dt.timestamp())


def epoch_to_local(epoch: int) -> datetime:
    """EPOCH 秒 -> 北京时间 datetime。"""
    return datetime.fromtimestamp(epoch, tz=CST)


def local_to_epoch(dt: datetime) -> int:
    """北京时间 datetime（或朴素 datetime，按 UTC+8 解释）-> EPOCH 秒。"""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=CST)
    return int(dt.astimezone(CST).timestamp())


def format_hour_label(dir_name: str) -> str:
    """小时目录名转展示用标签，如 "2026-09-15 00:00 ~ 01:00"。"""
    dt = parse_hour_dir(dir_name)
    if dt is None:
        return dir_name
    end = dt + timedelta(hours=1)
    return f"{dt.strftime('%Y-%m-%d %H:00')} ~ {end.strftime('%H:%M')}"


def is_mac_name(name: str) -> bool:
    """判断目录名是否形如摄像头 MAC 地址（12 位十六进制）。"""
    return bool(_MAC_RE.match(name))


def format_mac(mac: str) -> str:
    """MAC 地址转带分隔符的展示形式 A1B2C3D4E5F6 -> A1:B2:C3:D4:E5:F6。"""
    if not is_mac_name(mac):
        return mac
    upper = mac.upper()
    return ":".join(upper[i:i + 2] for i in range(0, 12, 2))
