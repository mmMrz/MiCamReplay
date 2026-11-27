"""H.265(HEVC) 实时转码。

为什么需要：小米摄像头这批录像的实际编码是 HEVC（hvc1）。Chrome / Edge 在没装
系统级 HEVC 扩展的 Windows 上完全解不了（canPlayType 返回空），表现为视频在播、
时间在走、但画面全黑、videoWidth 为 0。

本模块用自带的 ffmpeg 把片段实时转成 H.264 的 fragmented MP4 并通过 HTTP 边转边发，
浏览器不需要额外解码器，也不需要预生成任何文件。

ffmpeg 位置优先级：
    1. <app>/tools/ffmpeg.exe（随项目分发，推荐）
    2. 系统 PATH 里的 ffmpeg
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
TOOLS_FFMPEG = APP_DIR / "tools" / "ffmpeg.exe"
BUNDLED_FFMPEG = APP_DIR / "tools" / "ffmpeg"

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
PIPE_CHUNK = 32 * 1024

ENCODER_SOFTWARE = "software"
ENCODER_HARDWARE = "hardware"
VALID_ENCODERS = (ENCODER_SOFTWARE, ENCODER_HARDWARE)

_hardware_cache: bool | None = None


def find_ffmpeg() -> str | None:
    """定位可用的 ffmpeg 可执行文件。"""
    if TOOLS_FFMPEG.is_file():
        return str(TOOLS_FFMPEG)
    if BUNDLED_FFMPEG.is_file():
        return str(BUNDLED_FFMPEG)
    found = shutil.which("ffmpeg")
    return found or None


def hardware_available(ffmpeg: str | None = None) -> bool:
    """探测本机 ffmpeg 能不能用显卡编码（AMD AMF / Intel QSV / NVIDIA NVENC）。

    用 0.4 秒的纯色视频编一次，能跑通才算可用。结果进程内缓存，只探测一次。
    """
    global _hardware_cache
    if _hardware_cache is not None:
        return _hardware_cache

    ffmpeg = ffmpeg or find_ffmpeg()
    if not ffmpeg:
        _hardware_cache = False
        return False

    command = [
        ffmpeg, "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=c=black:s=320x240:r=10", "-t", "0.4",
        "-c:v", "h264_amf", "-quality", "speed",
        "-f", "null", "-",
    ]
    try:
        result = subprocess.run(
            command,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=20,
            creationflags=CREATE_NO_WINDOW,
        )
        _hardware_cache = result.returncode == 0
    except (OSError, subprocess.SubprocessError, subprocess.TimeoutExpired):
        _hardware_cache = False
    return _hardware_cache


def build_command(
    ffmpeg: str,
    source: Path,
    start_seconds: float,
    encoder: str = ENCODER_SOFTWARE,
) -> list[str]:
    """构造转码命令。

    -noaccurate_seek：跳到最近关键帧而非逐帧精确定位，把拖动后的等待从数秒压到零点几秒，
      代价是可能偏差一个 GOP（这批片段的 GOP 在 1 秒级，肉眼基本无感）。

    编码器两支：软件 libx264（兼容性最好）和显卡 h264_amf（更快，省 CPU）。
    两者的调优参数不通用，所以分开写，公共部分只保留封装和 seek。
    """
    start = max(0.0, float(start_seconds or 0))

    if encoder == ENCODER_HARDWARE:
        codec_flags = [
            "-c:v", "h264_amf",
            "-quality", "speed",
            "-g", "40",
            "-pix_fmt", "yuv420p",
        ]
    else:
        codec_flags = [
            "-c:v", "libx264",
            "-preset", "veryfast",
            "-tune", "zerolatency",
            "-crf", "25",
            "-pix_fmt", "yuv420p",
            "-g", "40",
            "-keyint_min", "40",
            "-sc_threshold", "0",
        ]

    return [
        ffmpeg,
        "-hide_banner",
        "-loglevel", "error",
        "-noaccurate_seek",
        "-ss", f"{start:.3f}",
        "-i", str(source),
        *codec_flags,
        "-c:a", "aac",
        "-b:a", "96k",
        "-flush_packets", "1",
        "-movflags", "frag_keyframe+empty_moov+default_base_moof",
        "-f", "mp4",
        "pipe:1",
    ]


def stream_transcode(
    handler,
    source: Path,
    start_seconds: float,
    encoder: str = ENCODER_SOFTWARE,
) -> None:
    """把转码结果直接写进 HTTP 响应（HTTP/1.1 + Connection: close，长度未知）。

    调用方需保证响应头尚未发送。客户端断开时会杀掉 ffmpeg 子进程，避免残留。
    """
    ffmpeg = find_ffmpeg()
    if ffmpeg is None:
        raise FileNotFoundError("未找到 ffmpeg，无法把 H.265 转成浏览器能播的格式")

    # 用户选了显卡但实际不可用（换机器、驱动挂了），静默退回软件编码
    if encoder not in VALID_ENCODERS:
        encoder = ENCODER_SOFTWARE
    if encoder == ENCODER_HARDWARE and not hardware_available(ffmpeg):
        encoder = ENCODER_SOFTWARE

    command = build_command(ffmpeg, source, start_seconds, encoder)
    process = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        creationflags=CREATE_NO_WINDOW,
    )

    try:
        stdout = process.stdout
        assert stdout is not None
        # read1 有数据就立刻返回，不会攒满 64KB，能把首帧尽早推给浏览器
        first_chunk = stdout.read1(1)
        if not first_chunk:
            handler.send_response(500)
            handler.send_header("Content-Type", "application/json; charset=utf-8")
            handler.send_header("Connection", "close")
            handler.close_connection = True
            body = '{"error": "转码失败，请检查 ffmpeg 是否可用"}'.encode("utf-8")
            handler.send_header("Content-Length", str(len(body)))
            handler.end_headers()
            handler.wfile.write(body)
            return

        handler.send_response(200)
        handler.send_header("Content-Type", "video/mp4")
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("Connection", "close")
        handler.end_headers()
        handler.close_connection = True

        handler.wfile.write(first_chunk)
        while True:
            chunk = stdout.read1(PIPE_CHUNK)
            if not chunk:
                break
            handler.wfile.write(chunk)
    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
        pass
    finally:
        if process.poll() is None:
            process.kill()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
