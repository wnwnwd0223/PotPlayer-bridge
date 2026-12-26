#!/usr/bin/env python3
"""
Unified Danmaku Hub (127.0.0.1:17864)
- Controls BiliBridge live danmaku (127.0.0.1:17863/<key>/danmaku)
- Converts Douyin web danmaku to ASS via open-source m13253/danmaku2ass and launches PotPlayer with /sub=
- Registers Windows global hotkey (default: Alt+D) to toggle danmaku while watching in PotPlayer
- Zero modifications to PotPlayer settings, LAV, DmitriRender, or madVR
"""

import ctypes
from ctypes import wintypes
import http.server
import io
import json
import os
import re
import secrets
import socketserver
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse
from xml.sax.saxutils import escape as xml_escape

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
VENDOR_DIR = os.path.join(BASE_DIR, "vendor")
CACHE_DIR = os.path.join(BASE_DIR, "cache")
CONFIG_PATH = os.path.join(BASE_DIR, "config.json")
PANEL_PATH = os.path.join(BASE_DIR, "panel.html")

DEFAULT_POTPLAYER_EXE = r"E:\Moive\PotPlayer(new)\PotPlayer\PotPlayerMini64.exe"
BILIBRIDGE_SETTINGS = os.path.join(
    os.environ.get("LOCALAPPDATA", ""), "BiliBridge", "settings.json"
)


def resolve_potplayer_exe():
    env_p = os.environ.get("POTPLAYER_EXE", "").strip()
    if env_p and os.path.exists(env_p):
        return env_p
    if os.path.exists(BILIBRIDGE_SETTINGS):
        try:
            with open(BILIBRIDGE_SETTINGS, "r", encoding="utf-8") as f:
                p = str(json.load(f).get("playerPath") or "").strip()
            if p and os.path.exists(p):
                return p
        except Exception:
            pass
    if os.path.exists(DEFAULT_POTPLAYER_EXE):
        return DEFAULT_POTPLAYER_EXE
    for cand in (
        r"C:\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe",
        r"D:\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe",
    ):
        if os.path.exists(cand):
            return cand
    return DEFAULT_POTPLAYER_EXE
BILIBRIDGE_ADDR = "127.0.0.1:17863"
HUB_HOST = "127.0.0.1"
HUB_PORT = 17864

os.makedirs(CACHE_DIR, exist_ok=True)
if VENDOR_DIR not in sys.path:
    sys.path.insert(0, VENDOR_DIR)

import danmaku2ass  # noqa: E402

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32

WM_COMMAND = 0x0111
WM_HOTKEY = 0x0312
WM_APP_RELOAD_HOTKEY = 0x8001
WM_QUIT = 0x0012
POT_CMD_TOGGLE_SUBTITLE = 10126

MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_WIN = 0x0008
MOD_NOREPEAT = 0x4000

HOTKEY_ID = 0x2468

DEFAULT_CONFIG = {
    "hotkey": "Alt+D",
    "douyin": {
        "enabled": True,
        "renderMode": "overlay165",
        "opacity": 85,
        "fontFace": "Microsoft YaHei",
        "fontSize": 36,
        "areaRatio": 0.5,
        "durationMarquee": 8.0,
        "blockKeywords": [],
    },
}

VK_MAP = {
    **{chr(c): c for c in range(ord("A"), ord("Z") + 1)},
    **{str(d): ord(str(d)) for d in range(0, 10)},
    **{f"F{i}": 0x70 + (i - 1) for i in range(1, 13)},
}


def parse_hotkey(spec: str):
    """Parse strings like 'Alt+D', 'Ctrl+Alt+D', 'F8' into (modifiers, vk)."""
    if not spec or not isinstance(spec, str):
        return (MOD_ALT | MOD_NOREPEAT, ord("D"))
    parts = [p.strip().upper() for p in spec.split("+") if p.strip()]
    mods = MOD_NOREPEAT
    vk = 0
    for p in parts:
        if p == "ALT":
            mods |= MOD_ALT
        elif p in ("CTRL", "CONTROL"):
            mods |= MOD_CONTROL
        elif p == "SHIFT":
            mods |= MOD_SHIFT
        elif p == "WIN":
            mods |= MOD_WIN
        elif p in VK_MAP:
            vk = VK_MAP[p]
    if vk == 0:
        return (MOD_ALT | MOD_NOREPEAT, ord("D"))
    return (mods, vk)


def load_config():
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                saved = json.load(f)
            if isinstance(saved.get("hotkey"), str) and saved["hotkey"].strip():
                cfg["hotkey"] = saved["hotkey"].strip()
            if isinstance(saved.get("douyin"), dict):
                for k, v in saved["douyin"].items():
                    if k in cfg["douyin"]:
                        cfg["douyin"][k] = v
        except Exception:
            pass
    return cfg


def save_config(cfg):
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    os.replace(tmp, CONFIG_PATH)


def read_bilibridge_key():
    if not os.path.exists(BILIBRIDGE_SETTINGS):
        return ""
    try:
        with open(BILIBRIDGE_SETTINGS, "r", encoding="utf-8") as f:
            data = json.load(f)
        return str(data.get("key") or "").strip()
    except Exception:
        return ""


def call_bilibridge_endpoint(route, payload=None, timeout=1.5):
    key = read_bilibridge_key()
    if not key:
        return {"ok": False, "connected": False, "error": "未找到 BiliBridge 配置"}
    url = f"http://{BILIBRIDGE_ADDR}/{key}/{route}"
    data = None
    headers = {}
    method = "GET"
    if payload is not None:
        method = "POST"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8"))
            body["connected"] = True
            return body
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return {"ok": False, "connected": False, "error": "BiliBridge 为旧版（请重启 BiliBridge）"}
        return {"ok": False, "connected": False, "error": f"HTTP {e.code}"}
    except Exception:
        return {"ok": False, "connected": False, "error": "BiliBridge 未运行"}


def call_bilibridge(payload=None, timeout=1.2):
    body = call_bilibridge_endpoint("danmaku", payload=payload, timeout=timeout)
    if not body.get("connected"):
        return {"connected": False, "error": body.get("error", "BiliBridge 未运行")}
    return {
        "connected": True,
        "enabled": bool(body.get("enabled", True)),
        "opacity": int(body.get("opacity", 100)),
        "overlayActive": bool(body.get("overlayActive", False)),
        "extOverlayActive": bool(body.get("extOverlayActive", False)),
        "extEnabled": bool(body.get("extEnabled", True)),
        "extOpacity": int(body.get("extOpacity", 85)),
        "version": str(body.get("version", "")),
    }


def filter_douyin_danmaku(danmaku_list, block_keywords):
    keywords = [k.strip().lower() for k in (block_keywords or []) if str(k).strip()]
    out = []
    for item in danmaku_list or []:
        if not isinstance(item, dict):
            continue
        text = str(item.get("text") or "").replace("\r", " ").replace("\n", " ").strip()
        if not text:
            continue
        low = text.lower()
        if any(kw in low for kw in keywords):
            continue
        offset_ms = item.get("offset_time", item.get("offsetTime", 0))
        try:
            t_ms = max(0, int(round(float(offset_ms))))
        except Exception:
            t_ms = 0
        mode = int(item.get("mode", 1) or 1)
        if mode not in (1, 4, 5):
            mode = 1
        color = int(item.get("color", 16777215) or 16777215)
        if color <= 0 or color > 16777215:
            color = 16777215
        out.append({"timeMs": t_ms, "mode": mode, "color": color, "text": text})
    return out


def push_douyin_overlay165(title, vw, vh, danmaku_list, dy_cfg):
    items = filter_douyin_danmaku(danmaku_list, dy_cfg.get("blockKeywords", []))
    clean_title = re.sub(r'[\r\n\t"]+', " ", str(title or "")).strip()[:60]
    area_pct = max(20, min(100, int(round(float(dy_cfg.get("areaRatio", 0.5)) * 100))))
    font_size = float(dy_cfg.get("fontSize", 36))
    font_scale = max(0.5, min(2.0, round(font_size / 36.0, 2)))
    opacity = max(20, min(100, int(dy_cfg.get("opacity", 85))))
    payload = {
        "title": clean_title,
        "width": int(vw or 0),
        "height": int(vh or 0),
        "area": area_pct,
        "fontScale": font_scale,
        "enabled": bool(dy_cfg.get("enabled", True)),
        "opacity": opacity,
        "items": items,
    }
    res = call_bilibridge_endpoint("external-danmaku", payload=payload, timeout=2.5)
    return bool(res.get("ok")), len(items), res.get("error", "")


def find_potplayer_hwnd():
    for cls in ("PotPlayer64", "PotPlayer"):
        hwnd = user32.FindWindowW(cls, None)
        if hwnd:
            return int(hwnd)
    return 0


def toggle_potplayer_subtitles():
    hwnd = find_potplayer_hwnd()
    if not hwnd:
        return {"ok": False, "error": "PotPlayer 未运行"}
    user32.PostMessageW(hwnd, WM_COMMAND, POT_CMD_TOGGLE_SUBTITLE, 0)
    return {"ok": True, "hwnd": hwnd}


def build_bilibili_xml_from_douyin(danmaku_list, block_keywords):
    keywords = [k.strip().lower() for k in (block_keywords or []) if str(k).strip()]
    lines = ['<?xml version="1.0" encoding="UTF-8"?><i>']
    kept = 0
    for item in danmaku_list or []:
        if not isinstance(item, dict):
            continue
        text = str(item.get("text") or "").replace("\r", " ").replace("\n", " ").strip()
        if not text:
            continue
        low = text.lower()
        if any(kw in low for kw in keywords):
            continue
        offset_ms = item.get("offset_time", item.get("offsetTime", 0))
        try:
            t_sec = max(0.0, float(offset_ms) / 1000.0)
        except Exception:
            t_sec = 0.0
        mode = int(item.get("mode", 1) or 1)
        if mode not in (1, 4, 5):
            mode = 1
        color = int(item.get("color", 16777215) or 16777215)
        if color <= 0 or color > 16777215:
            color = 16777215
        lines.append(
            f'<d p="{t_sec:.3f},{mode},25,{color},0,0,0,0">{xml_escape(text)}</d>'
        )
        kept += 1
    lines.append("</i>")
    return "".join(lines), kept


def prune_cache(max_files=30):
    try:
        entries = [
            os.path.join(CACHE_DIR, name)
            for name in os.listdir(CACHE_DIR)
            if name.endswith(".ass")
        ]
        if len(entries) <= max_files:
            return
        entries.sort(key=lambda p: os.path.getmtime(p), reverse=True)
        for old in entries[max_files:]:
            try:
                os.remove(old)
            except OSError:
                pass
    except OSError:
        pass


def generate_douyin_ass(aweme_id, danmaku_list, video_width, video_height, douyin_cfg):
    xml_str, kept = build_bilibili_xml_from_douyin(
        danmaku_list, douyin_cfg.get("blockKeywords", [])
    )
    if kept == 0:
        return "", 0

    vw = int(video_width or 0)
    vh = int(video_height or 0)
    # Use clean 1080p virtual canvas matching orientation so font size stays consistent
    if vw > 0 and vh > 0 and vh > vw:
        stage_w, stage_h = 1080, 1920
    else:
        stage_w, stage_h = 1920, 1080

    area_ratio = float(douyin_cfg.get("areaRatio", 0.5))
    area_ratio = max(0.2, min(1.0, area_ratio))
    reserve_blank = int(stage_h * (1.0 - area_ratio))

    opacity_pct = float(douyin_cfg.get("opacity", 85))
    opacity_pct = max(20.0, min(100.0, opacity_pct))
    text_opacity = opacity_pct / 100.0

    font_face = str(douyin_cfg.get("fontFace") or "Microsoft YaHei").strip()
    font_size = float(douyin_cfg.get("fontSize", 36))
    font_size = max(18.0, min(72.0, font_size))

    duration_marquee = float(douyin_cfg.get("durationMarquee", 8.0))
    duration_marquee = max(3.0, min(16.0, duration_marquee))

    safe_id = re.sub(r"[^0-9A-Za-z_-]", "", str(aweme_id or "")) or str(int(time.time()))
    out_path = os.path.join(CACHE_DIR, f"douyin_{safe_id}.ass")

    danmaku2ass.Danmaku2ASS(
        [io.StringIO(xml_str)],
        "Bilibili",
        out_path,
        stage_w,
        stage_h,
        reserve_blank=reserve_blank,
        font_face=font_face,
        font_size=font_size,
        text_opacity=text_opacity,
        duration_marquee=duration_marquee,
        duration_still=5.0,
        is_reduce_comments=True,
    )
    prune_cache()
    return out_path, kept


DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/132.0.0.0 Safari/537.36 Edg/132.0.0.0"
)

STREAM_STORE = {}  # stream_id -> { urls, referer, user_agent, created }
STREAM_LOCK = threading.Lock()


def register_proxy_stream(urls, referer="https://www.douyin.com/", user_agent=""):
    clean_urls = []
    seen = set()
    for u in urls or []:
        s = str(u or "").strip()
        if s.startswith(("http://", "https://")) and s not in seen:
            seen.add(s)
            clean_urls.append(s)
    if not clean_urls:
        return ""
    sid = secrets.token_hex(8)
    with STREAM_LOCK:
        # Keep only the 20 most recent streams
        if len(STREAM_STORE) >= 20:
            oldest = sorted(STREAM_STORE.items(), key=lambda kv: kv[1]["created"])[: len(STREAM_STORE) - 19]
            for k, _ in oldest:
                STREAM_STORE.pop(k, None)
        STREAM_STORE[sid] = {
            "urls": clean_urls,
            "referer": referer or "https://www.douyin.com/",
            "user_agent": user_agent or DEFAULT_UA,
            "created": time.time(),
            "last_status": 0,
            "last_error": "",
        }
    return sid


def launch_potplayer(url, referer="", seek_str="", title="", sub_path=""):
    pot_exe = resolve_potplayer_exe()
    if not os.path.exists(pot_exe):
        raise FileNotFoundError(f"找不到 PotPlayer: {pot_exe}")
    args = [pot_exe, url]
    if referer:
        args.append(f"/referer={referer}")
    if seek_str:
        args.append(f"/seek={seek_str}")
    if title:
        clean_title = re.sub(r'[\r\n\t"]+', " ", str(title)).strip()[:60]
        if clean_title:
            args.append(f"/title={clean_title}")
    if sub_path and os.path.exists(sub_path):
        args.append(f"/sub={sub_path}")
    args.append("/current")
    subprocess.Popen(args, cwd=os.path.dirname(pot_exe))


class HubState:
    def __init__(self):
        self.lock = threading.Lock()
        self.config = load_config()
        self.last_douyin = None
        self.last_hotkey_event = None
        self.hotkey_registered = False
        self.hotkey_error = ""
        self.hotkey_thread_id = 0
        self.httpd = None

    def handle_global_hotkey(self):
        bili = call_bilibridge(timeout=0.5)
        now = time.strftime("%H:%M:%S")
        if bili.get("connected") and bili.get("overlayActive"):
            res = call_bilibridge({"toggle": True}, timeout=0.8)
            state_txt = "已开启" if res.get("enabled") else "已关闭"
            event = {"time": now, "target": "bilibili", "message": f"B站弹幕{state_txt}"}
        elif bili.get("connected") and bili.get("extOverlayActive"):
            res = call_bilibridge_endpoint("external-danmaku/settings", {"toggle": True}, timeout=0.8)
            en = bool(res.get("enabled", False))
            with self.lock:
                self.config["douyin"]["enabled"] = en
                save_config(self.config)
            state_txt = "已开启" if en else "已关闭"
            event = {"time": now, "target": "douyin", "message": f"抖音 165Hz 弹幕{state_txt}"}
        elif find_potplayer_hwnd():
            toggle_potplayer_subtitles()
            event = {"time": now, "target": "potplayer", "message": "已切换 PotPlayer 字幕弹幕显示"}
        elif bili.get("connected"):
            res = call_bilibridge({"toggle": True}, timeout=0.8)
            state_txt = "已开启" if res.get("enabled") else "已关闭"
            event = {"time": now, "target": "bilibili", "message": f"B站默认弹幕{state_txt}"}
        else:
            event = {"time": now, "target": "none", "message": "PotPlayer 与 BiliBridge 均未运行"}
        with self.lock:
            self.last_hotkey_event = event
        return event


STATE = HubState()


def hotkey_loop():
    tid = kernel32.GetCurrentThreadId()
    STATE.hotkey_thread_id = tid

    # Force message queue creation
    msg = wintypes.MSG()
    user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)

    def register_current():
        user32.UnregisterHotKey(None, HOTKEY_ID)
        with STATE.lock:
            spec = STATE.config.get("hotkey", "Alt+D")
        mods, vk = parse_hotkey(spec)
        ok = bool(user32.RegisterHotKey(None, HOTKEY_ID, mods, vk))
        with STATE.lock:
            STATE.hotkey_registered = ok
            STATE.hotkey_error = "" if ok else f"快捷键 {spec} 注册失败（可能被其他程序占用）"

    register_current()

    while True:
        ret = user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
        if ret <= 0:
            break
        if msg.message == WM_HOTKEY and msg.wParam == HOTKEY_ID:
            threading.Thread(target=STATE.handle_global_hotkey, daemon=True).start()
        elif msg.message == WM_APP_RELOAD_HOTKEY:
            register_current()

    user32.UnregisterHotKey(None, HOTKEY_ID)


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class HubHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0 or length > 8 * 1024 * 1024:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def handle_stream_proxy(self, sid, head_only=False):
        with STREAM_LOCK:
            entry = STREAM_STORE.get(sid)
        if not entry:
            self.send_error(404, "stream not found")
            return

        range_hdr = self.headers.get("Range")
        base_headers = {
            "User-Agent": entry["user_agent"],
            "Referer": entry["referer"],
            "Origin": "https://www.douyin.com",
            "Accept": "*/*",
            "Accept-Encoding": "identity",
            "Connection": "keep-alive",
        }
        if range_hdr:
            base_headers["Range"] = range_hdr

        resp = None
        last_err = ""
        for upstream_url in entry["urls"]:
            try:
                req = urllib.request.Request(
                    upstream_url,
                    headers=base_headers,
                    method="HEAD" if head_only else "GET",
                )
                resp = urllib.request.urlopen(req, timeout=15)
                entry["last_status"] = getattr(resp, "status", 200)
                entry["last_error"] = ""
                break
            except urllib.error.HTTPError as e:
                last_err = f"HTTP {e.code} ({urlparse(upstream_url).hostname})"
                entry["last_status"] = e.code
                entry["last_error"] = last_err
                try:
                    e.close()
                except Exception:
                    pass
            except Exception as e:
                last_err = f"{type(e).__name__}: {e}"
                entry["last_error"] = last_err

        if resp is None:
            self.send_error(502, f"Upstream failed: {last_err}")
            return

        try:
            status = getattr(resp, "status", 200)
            self.send_response(status)
            ct = resp.headers.get("Content-Type") or "video/mp4"
            self.send_header("Content-Type", ct)
            self.send_header("Accept-Ranges", resp.headers.get("Accept-Ranges") or "bytes")
            for h in ("Content-Length", "Content-Range"):
                v = resp.headers.get(h)
                if v:
                    self.send_header(h, v)
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

            if not head_only:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    try:
                        self.wfile.write(chunk)
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                        break
        finally:
            try:
                resp.close()
            except Exception:
                pass

    def do_HEAD(self):
        path = self.path.split("?", 1)[0]
        m = re.match(r"^/stream/([0-9a-f]+)(?:\.[A-Za-z0-9]+)?$", path)
        if m:
            self.handle_stream_proxy(m.group(1), head_only=True)
            return
        self.send_response(404)
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        m = re.match(r"^/stream/([0-9a-f]+)(?:\.[A-Za-z0-9]+)?$", path)
        if m:
            self.handle_stream_proxy(m.group(1), head_only=False)
            return

        if path in ("/", "/index.html"):
            try:
                with open(PANEL_PATH, "rb") as f:
                    data = f.read()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except OSError:
                self.send_json({"ok": False, "error": "panel.html missing"}, 500)
            return

        if path == "/api/state":
            bili = call_bilibridge(timeout=0.8)
            with STATE.lock:
                cfg = json.loads(json.dumps(STATE.config))
                last_dy = None
                if STATE.last_douyin:
                    last_dy = {
                        "awemeId": STATE.last_douyin.get("awemeId", ""),
                        "title": STATE.last_douyin.get("title", ""),
                        "rawCount": len(STATE.last_douyin.get("danmaku") or []),
                        "keptCount": STATE.last_douyin.get("keptCount", 0),
                        "renderMode": STATE.last_douyin.get("renderMode", "overlay165"),
                        "assPath": STATE.last_douyin.get("assPath", ""),
                        "proxyUrl": STATE.last_douyin.get("proxyUrl", ""),
                        "time": STATE.last_douyin.get("time", ""),
                    }
                hk_ok = STATE.hotkey_registered
                hk_err = STATE.hotkey_error
                hk_ev = STATE.last_hotkey_event
            self.send_json(
                {
                    "ok": True,
                    "hubPort": HUB_PORT,
                    "potplayerRunning": bool(find_potplayer_hwnd()),
                    "bilibridge": bili,
                    "config": cfg,
                    "hotkeyRegistered": hk_ok,
                    "hotkeyError": hk_err,
                    "lastHotkeyEvent": hk_ev,
                    "lastDouyin": last_dy,
                }
            )
            return

        self.send_json({"ok": False, "error": "not found"}, 404)

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        try:
            body = self.read_json_body()
        except Exception:
            self.send_json({"ok": False, "error": "invalid json"}, 400)
            return

        if path == "/api/bilibridge/danmaku":
            payload = {}
            if "toggle" in body:
                payload["toggle"] = bool(body["toggle"])
            if "enabled" in body:
                payload["enabled"] = bool(body["enabled"])
            if "opacity" in body:
                payload["opacity"] = int(body["opacity"])
            res = call_bilibridge(payload, timeout=1.5)
            self.send_json({"ok": bool(res.get("connected")), "bilibridge": res})
            return

        if path == "/api/potplayer/toggle-sub":
            res = toggle_potplayer_subtitles()
            self.send_json(res)
            return

        if path == "/api/hotkey/test":
            ev = STATE.handle_global_hotkey()
            self.send_json({"ok": True, "event": ev})
            return

        if path == "/api/config":
            hotkey_changed = False
            with STATE.lock:
                if isinstance(body.get("hotkey"), str) and body["hotkey"].strip():
                    new_hk = body["hotkey"].strip()
                    if new_hk != STATE.config.get("hotkey"):
                        STATE.config["hotkey"] = new_hk
                        hotkey_changed = True
                if isinstance(body.get("douyin"), dict):
                    dy = STATE.config["douyin"]
                    in_dy = body["douyin"]
                    if "enabled" in in_dy:
                        dy["enabled"] = bool(in_dy["enabled"])
                    if "renderMode" in in_dy and in_dy["renderMode"] in ("overlay165", "ass"):
                        dy["renderMode"] = in_dy["renderMode"]
                    if "opacity" in in_dy:
                        dy["opacity"] = max(20, min(100, int(in_dy["opacity"])))
                    if "fontFace" in in_dy and str(in_dy["fontFace"]).strip():
                        dy["fontFace"] = str(in_dy["fontFace"]).strip()[:50]
                    if "fontSize" in in_dy:
                        dy["fontSize"] = max(18, min(72, int(in_dy["fontSize"])))
                    if "areaRatio" in in_dy:
                        dy["areaRatio"] = max(0.2, min(1.0, float(in_dy["areaRatio"])))
                    if "durationMarquee" in in_dy:
                        dy["durationMarquee"] = max(3.0, min(16.0, float(in_dy["durationMarquee"])))
                    if "blockKeywords" in in_dy and isinstance(in_dy["blockKeywords"], list):
                        dy["blockKeywords"] = [
                            str(x).strip() for x in in_dy["blockKeywords"] if str(x).strip()
                        ][:200]
                save_config(STATE.config)
                cfg_copy = json.loads(json.dumps(STATE.config))

            # Sync Douyin live enabled/opacity immediately to running 165Hz overlay
            if isinstance(body.get("douyin"), dict):
                live_patch = {}
                if "enabled" in body["douyin"]:
                    live_patch["enabled"] = bool(cfg_copy["douyin"]["enabled"])
                if "opacity" in body["douyin"]:
                    live_patch["opacity"] = int(cfg_copy["douyin"]["opacity"])
                if live_patch:
                    call_bilibridge_endpoint("external-danmaku/settings", live_patch, timeout=0.6)

            if hotkey_changed and STATE.hotkey_thread_id:
                user32.PostThreadMessageW(STATE.hotkey_thread_id, WM_APP_RELOAD_HOTKEY, 0, 0)
                time.sleep(0.1)

            with STATE.lock:
                hk_ok = STATE.hotkey_registered
                hk_err = STATE.hotkey_error
            self.send_json(
                {
                    "ok": True,
                    "config": cfg_copy,
                    "hotkeyRegistered": hk_ok,
                    "hotkeyError": hk_err,
                }
            )
            return

        if path == "/api/douyin/play":
            url = str(body.get("url") or "").strip()
            url_list = body.get("urlList") if isinstance(body.get("urlList"), list) else []
            all_urls = [url] + [str(u) for u in url_list if u]
            all_urls = [u.strip() for u in all_urls if u.strip().startswith(("http://", "https://"))]
            if not all_urls:
                self.send_json({"ok": False, "error": "invalid video url"}, 400)
                return
            aweme_id = str(body.get("awemeId") or "").strip()
            title = str(body.get("title") or "").strip()
            seek_str = str(body.get("seekStr") or "").strip()
            user_agent = str(body.get("userAgent") or "").strip()
            vw = int(body.get("videoWidth") or 0)
            vh = int(body.get("videoHeight") or 0)
            danmaku_list = body.get("danmaku") if isinstance(body.get("danmaku"), list) else []

            with STATE.lock:
                dy_cfg = json.loads(json.dumps(STATE.config["douyin"]))

            ass_path = ""
            kept = 0
            render_mode = dy_cfg.get("renderMode", "overlay165")
            used_mode = render_mode

            sid = register_proxy_stream(
                all_urls,
                referer="https://www.douyin.com/",
                user_agent=user_agent,
            )
            proxy_url = f"http://{HUB_HOST}:{HUB_PORT}/stream/{sid}.mp4"

            if render_mode == "ass":
                call_bilibridge_endpoint("external-danmaku/settings", {"stop": True}, timeout=0.5)
                if dy_cfg.get("enabled", True) and danmaku_list:
                    try:
                        ass_path, kept = generate_douyin_ass(aweme_id, danmaku_list, vw, vh, dy_cfg)
                    except Exception:
                        ass_path, kept = "", 0
                try:
                    launch_potplayer(proxy_url, seek_str=seek_str, title=title, sub_path=ass_path)
                except Exception as e:
                    self.send_json({"ok": False, "error": str(e)}, 500)
                    return
            else:
                # Default 165Hz high-refresh native overlay via BiliBridge engine (silky smooth with DR 165fps!)
                try:
                    launch_potplayer(proxy_url, seek_str=seek_str, title=title, sub_path="")
                except Exception as e:
                    self.send_json({"ok": False, "error": str(e)}, 500)
                    return
                if danmaku_list:
                    ok_ov, kept_ov, _ = push_douyin_overlay165(title, vw, vh, danmaku_list, dy_cfg)
                    if ok_ov:
                        kept = kept_ov
                        used_mode = "overlay165"
                    elif dy_cfg.get("enabled", True):
                        # Fallback to ASS if BiliBridge isn't running
                        try:
                            ass_path, kept = generate_douyin_ass(aweme_id, danmaku_list, vw, vh, dy_cfg)
                            if ass_path:
                                launch_potplayer(proxy_url, seek_str=seek_str, title=title, sub_path=ass_path)
                                used_mode = "ass"
                        except Exception:
                            pass
                else:
                    call_bilibridge_endpoint("external-danmaku/settings", {"stop": True}, timeout=0.5)

            with STATE.lock:
                STATE.last_douyin = {
                    "url": all_urls[0],
                    "urlList": all_urls,
                    "userAgent": user_agent,
                    "proxyUrl": proxy_url,
                    "awemeId": aweme_id,
                    "title": title,
                    "videoWidth": vw,
                    "videoHeight": vh,
                    "danmaku": danmaku_list,
                    "keptCount": kept,
                    "renderMode": used_mode,
                    "assPath": ass_path,
                    "time": time.strftime("%H:%M:%S"),
                }

            self.send_json(
                {
                    "ok": True,
                    "proxyUrl": proxy_url,
                    "renderMode": used_mode,
                    "danmakuEnabled": bool(dy_cfg.get("enabled", True)),
                    "rawCount": len(danmaku_list),
                    "keptCount": kept,
                    "assPath": ass_path,
                }
            )
            return

        if path == "/api/douyin/reload":
            with STATE.lock:
                last = STATE.last_douyin
                dy_cfg = json.loads(json.dumps(STATE.config["douyin"]))
            if not last:
                self.send_json({"ok": False, "error": "还没有通过一键播放打开过抖音视频"}, 400)
                return
            render_mode = dy_cfg.get("renderMode", "overlay165")
            ass_path = ""
            kept = 0
            if render_mode == "overlay165":
                ok_ov, kept_ov, err_ov = push_douyin_overlay165(
                    last.get("title", ""),
                    last.get("videoWidth", 0),
                    last.get("videoHeight", 0),
                    last.get("danmaku", []),
                    dy_cfg,
                )
                if not ok_ov:
                    self.send_json({"ok": False, "error": err_ov or "BiliBridge 165Hz 弹幕引擎未连接"}, 500)
                    return
                kept = kept_ov
            else:
                call_bilibridge_endpoint("external-danmaku/settings", {"stop": True}, timeout=0.5)
                if dy_cfg.get("enabled", True) and last.get("danmaku"):
                    ass_path, kept = generate_douyin_ass(
                        last.get("awemeId", ""),
                        last.get("danmaku", []),
                        last.get("videoWidth", 0),
                        last.get("videoHeight", 0),
                        dy_cfg,
                    )
                play_target = last.get("proxyUrl") or last["url"]
                launch_potplayer(
                    play_target,
                    title=last.get("title", ""),
                    sub_path=ass_path,
                )
            with STATE.lock:
                STATE.last_douyin["keptCount"] = kept
                STATE.last_douyin["assPath"] = ass_path
                STATE.last_douyin["renderMode"] = render_mode
            self.send_json({"ok": True, "renderMode": render_mode, "keptCount": kept, "assPath": ass_path})
            return

        if path == "/api/shutdown":
            self.send_json({"ok": True})
            threading.Thread(target=shutdown_hub, daemon=True).start()
            return

        self.send_json({"ok": False, "error": "not found"}, 404)


def shutdown_hub():
    time.sleep(0.15)
    if STATE.hotkey_thread_id:
        user32.PostThreadMessageW(STATE.hotkey_thread_id, WM_QUIT, 0, 0)
    if STATE.httpd:
        STATE.httpd.shutdown()


def main():
    # Single-instance mutex
    mutex = kernel32.CreateMutexW(None, False, "Local\\DouyinBiliDanmakuHub")
    if kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
        return

    hk_thread = threading.Thread(target=hotkey_loop, daemon=True)
    hk_thread.start()

    httpd = ThreadingHTTPServer((HUB_HOST, HUB_PORT), HubHandler)
    STATE.httpd = httpd
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if STATE.hotkey_thread_id:
            user32.PostThreadMessageW(STATE.hotkey_thread_id, WM_QUIT, 0, 0)
        httpd.server_close()
        if mutex:
            kernel32.CloseHandle(mutex)


if __name__ == "__main__":
    main()
