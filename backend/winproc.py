from __future__ import annotations
import os
import subprocess


def _creationflags() -> int:
    """No console window flashing on Windows for each gh / claude call."""
    return getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0


def idle_seconds() -> float | None:
    """Time since the last input in the Windows session running Trame."""
    if os.name != "nt":
        return None

    import ctypes
    from ctypes import wintypes

    class LastInputInfo(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]

    user32 = ctypes.WinDLL("user32")
    get_tick_count = ctypes.WinDLL("kernel32").GetTickCount
    get_tick_count.restype = wintypes.DWORD
    last_input = LastInputInfo(ctypes.sizeof(LastInputInfo), 0)
    if not user32.GetLastInputInfo(ctypes.byref(last_input)):
        return None
    # Both values are 32-bit ticks, including across the Windows tick counter wrap.
    elapsed = (get_tick_count() - last_input.dwTime) & 0xFFFFFFFF
    return elapsed / 1000 if elapsed < 0x80000000 else None
