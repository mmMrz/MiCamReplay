"""HTTP Range 支持：让浏览器可以拖动视频进度条并只请求需要的片段。

只用标准库实现，行为遵循 RFC 7233 的单范围语义：
    - 合法单范围  -> 206 Partial Content
    - 合法多范围  -> 退化为 200 全量返回（合法简化，浏览器可正常播放）
    - 语法非法    -> 忽略 Range，返回 200
    - 范围越界    -> 416 Range Not Satisfiable，并给出 Content-Range: bytes */size
"""

from __future__ import annotations

from pathlib import Path
from typing import BinaryIO

CHUNK_SIZE = 64 * 1024


class RangeNotSatisfiable(Exception):
    """请求的 Range 无法满足（应返回 416）。"""

    def __init__(self, file_size: int) -> None:
        super().__init__("range not satisfiable")
        self.file_size = file_size


def parse_range_header(header: str | None, file_size: int) -> tuple[int, int] | None:
    """解析 Range 头。

    返回 (start, end) 闭区间；返回 None 表示应忽略 Range 返回完整文件。
    范围越界抛出 RangeNotSatisfiable。
    """
    if not header:
        return None

    header = header.strip()
    if not header.lower().startswith("bytes="):
        return None

    spec = header[len("bytes="):].strip()
    # 多范围请求按简化处理：忽略 Range，返回整个文件。
    if "," in spec:
        return None

    if "-" not in spec:
        return None

    start_text, end_text = spec.split("-", 1)
    start_text = start_text.strip()
    end_text = end_text.strip()

    if not start_text:
        # 后缀形式 bytes=-N，表示最后 N 个字节。
        if not end_text.isdigit():
            return None
        suffix = int(end_text)
        if suffix <= 0:
            raise RangeNotSatisfiable(file_size)
        start = max(file_size - suffix, 0)
        return start, file_size - 1

    if not start_text.isdigit():
        return None

    start = int(start_text)
    if start >= file_size:
        raise RangeNotSatisfiable(file_size)

    if end_text:
        if not end_text.isdigit():
            return None
        end = int(end_text)
        if end < start:
            raise RangeNotSatisfiable(file_size)
        end = min(end, file_size - 1)
    else:
        end = file_size - 1

    return start, end


def _read_exact_range(file_obj: BinaryIO, start: int, length: int, writer) -> None:
    """把文件中 [start, start+length) 的内容分块写给 writer。"""
    file_obj.seek(start)
    remaining = length
    while remaining > 0:
        chunk = file_obj.read(min(CHUNK_SIZE, remaining))
        if not chunk:
            break
        writer(chunk)
        remaining -= len(chunk)


def send_file_with_range(
    handler,
    path: Path,
    content_type: str = "video/mp4",
    extra_headers: dict[str, str] | None = None,
) -> None:
    """向客户端发送文件，自动处理 HEAD 与 Range。

    handler 需为 http.server.BaseHTTPRequestHandler 的子类实例。
    """
    try:
        file_size = path.stat().st_size
    except OSError:
        _send_error(handler, 404, "文件不可读")
        return

    is_head = handler.command == "HEAD"
    range_header = handler.headers.get("Range")
    try:
        byte_range = parse_range_header(range_header, file_size)
    except RangeNotSatisfiable:
        handler.send_response(416)
        handler.send_header("Content-Range", f"bytes */{file_size}")
        handler.send_header("Content-Length", "0")
        handler.send_header("Accept-Ranges", "bytes")
        handler.end_headers()
        return

    if byte_range is None:
        start, end = 0, file_size - 1
        status = 200
    else:
        start, end = byte_range
        status = 206

    length = max(end - start + 1, 0)

    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Accept-Ranges", "bytes")
    handler.send_header("Content-Length", str(length))
    # NAS 上的文件可能被摄像头继续写入，禁止强缓存以免看到旧内容。
    handler.send_header("Cache-Control", "no-cache")
    if status == 206:
        handler.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
    if extra_headers:
        for key, value in extra_headers.items():
            handler.send_header(key, value)
    handler.end_headers()

    if is_head or length == 0:
        return

    try:
        with path.open("rb") as file_obj:
            _read_exact_range(file_obj, start, length, handler.wfile.write)
    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
        # 用户拖动进度条会主动掐断连接，属正常现象。
        return


def _send_error(handler, code: int, message: str) -> None:
    body = message.encode("utf-8")
    handler.send_response(code)
    handler.send_header("Content-Type", "text/plain; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    if handler.command != "HEAD":
        handler.wfile.write(body)
