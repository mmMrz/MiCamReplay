"""用户配置持久化：记住上次选择的录像根目录、编码器、最近用过的目录。

配置文件放在 app/data/config.json，与代码同目录，便于整个 app 文件夹整体移动。
写入采用"临时文件 + 原子替换"，避免断电/异常导致配置损坏。
"""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from typing import Any

APP_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = APP_DIR / "data"
CONFIG_FILE = DATA_DIR / "config.json"

MAX_RECENT = 6

_STRING_KEYS = ("root", "encoder")


def load_config() -> dict[str, Any]:
    """读取配置；文件缺失或损坏时返回默认值。"""
    data: dict[str, Any] = {
        "root": "",
        "encoder": "software",
        "recentRoots": [],
    }
    try:
        with CONFIG_FILE.open("r", encoding="utf-8") as file_obj:
            parsed = json.load(file_obj)
        if isinstance(parsed, dict):
            for key in _STRING_KEYS:
                if key in parsed and isinstance(parsed[key], str):
                    data[key] = parsed[key]
            recents = parsed.get("recentRoots")
            if isinstance(recents, list):
                data["recentRoots"] = [
                    item for item in recents if isinstance(item, str) and item
                ][:MAX_RECENT]
    except (OSError, ValueError):
        pass
    return data


def save_config(patch: dict[str, Any]) -> dict[str, Any]:
    """合并并保存配置，返回保存后的完整配置。"""
    current = load_config()
    for key, value in patch.items():
        if key in _STRING_KEYS and isinstance(value, str):
            current[key] = value
        elif key == "recentRoots" and isinstance(value, list):
            current["recentRoots"] = [
                item for item in value if isinstance(item, str) and item
            ][:MAX_RECENT]

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    temp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", dir=str(DATA_DIR), delete=False, suffix=".tmp"
        ) as temp_file:
            json.dump(current, temp_file, ensure_ascii=False, indent=2)
            temp_path = Path(temp_file.name)
        os.replace(temp_path, CONFIG_FILE)
    finally:
        if temp_path is not None and temp_path.exists():
            try:
                temp_path.unlink()
            except OSError:
                pass

    return current


def push_recent(path: str) -> list[str]:
    """把路径插到"最近使用"最前面，去重并限制条数。"""
    if not path:
        return load_config()["recentRoots"]
    current = load_config()
    recents = [item for item in current["recentRoots"] if item != path]
    recents.insert(0, path)
    save_config({"recentRoots": recents})
    return load_config()["recentRoots"]
