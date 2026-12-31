import ctypes
from ctypes import wintypes as W
import hashlib
import os
import re
import secrets
import shutil
import socket
import string
import struct
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import psutil
import win32api
import win32con
import win32gui
import win32process

try:
    from pywinauto import Desktop as UiaDesktop
except Exception:
    UiaDesktop = None

INSTALLER_URL = "https://github.com/z19910928-afk/MoyuAINovelCreation/releases/download/v0.1.17/Moyu-0.1.17-win-x64.exe"
INSTALLER_SIZE = 133240472
INSTALLER_SHA256 = "f0374dd0c1faae82ba0fd9388ed6682b21df8daa9a58d238ab68d57dbb98de0c"
EXPECTED_VERSION = (0, 1, 17)
PHASE_TIMEOUT = 120
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

DIALOG_TITLE = "\u8fd8\u6709\u672a\u4fdd\u5b58\u7684\u4fee\u6539"
LABEL_CONTINUE = "\u7ee7\u7eed\u7f16\u8f91"
LABEL_EXIT = "\u4ecd\u7136\u9000\u51fa"
LABEL_CLOSE = "\u5173\u95ed"
LABEL_CLOSE_WINDOW = "\u5173\u95ed\u7a97\u53e3"
LABEL_UNINSTALL = "\u5378\u8f7d"

CURRENT_STAGE = "init"
INSTALL_DIR = None
ACTIVE_CHILD = None
TRACKED_POPENS = []
TRACKED_PROCESSES = []
TRACKED_PORTS = set()


class Failure(Exception):
    pass


def emit(line):
    sys.stdout.write(str(line) + "\n")
    sys.stdout.flush()


def fail(code):
    raise Failure(code)


JOB_HANDLE=None
K=ctypes.WinDLL("kernel32",use_last_error=True)
K.CreateJobObjectW.restype=W.HANDLE
K.GetCurrentProcess.restype=W.HANDLE
K.AssignProcessToJobObject.argtypes=[W.HANDLE,W.HANDLE]
K.QueryInformationJobObject.argtypes=[W.HANDLE,ctypes.c_int,ctypes.c_void_p,W.DWORD,ctypes.c_void_p]
class _J(ctypes.Structure):
    _fields_=[("t",ctypes.c_ulonglong*4),("d",W.DWORD*4)]
def job_count():
    if JOB_HANDLE is None:return None
    a=_J()
    if not K.QueryInformationJobObject(JOB_HANDLE,1,ctypes.byref(a),ctypes.sizeof(a),None):
        emit(f"WIN_JOB_QUERY_FAIL err={ctypes.get_last_error()}");return None
    return int(a.d[2])
def init_self_job():
    global JOB_HANDLE
    if JOB_HANDLE is not None:return
    h=K.CreateJobObjectW(None,None)
    if not h:
        emit(f"WIN_JOB_INIT_FAIL step=create err={ctypes.get_last_error()}");fail("JOB_CREATE")
    if not K.AssignProcessToJobObject(h,K.GetCurrentProcess()):
        emit(f"WIN_JOB_INIT_FAIL step=assign err={ctypes.get_last_error()}");fail("JOB_ASSIGN")
    JOB_HANDLE=h;c=job_count()
    if c is None or c<1:
        emit(f"WIN_JOB_INIT_FAIL step=query active={c}");fail("JOB_QUERY")
    emit(f"WIN_JOB_INIT=1 active={c}")
def wait_job_only_self(sec,why):
    if JOB_HANDLE is None:
        emit(f"WIN_JOB_FAIL reason={why} active=missing");return False
    end=time.monotonic()+sec;last=None
    while time.monotonic()<end:
        last=job_count()
        if last==1:
            emit(f"WIN_JOB_OK reason={why} active=1");return True
        if last is None:break
        time.sleep(0.1)
    emit(f"WIN_JOB_FAIL reason={why} active={last} timeout={sec}");return False


def sanitize_code(value):
    text = re.sub(r"[^A-Z0-9_]", "_", str(value).upper())[:48]
    return text or "FAIL"


def norm_label(value):
    if value is None:
        return ""
    text = str(value).replace("&", "").strip()
    text = re.sub(r"\s*\([A-Za-z0-9]\)\s*$", "", text).strip()
    return text


def make_env(cell):
    tmp = cell / "tmp"
    appdata = cell / "appdata"
    localappdata = cell / "localappdata"
    for directory in (tmp, appdata, localappdata):
        directory.mkdir(parents=True, exist_ok=True)

    keep = [
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "PATH",
        "NUMBER_OF_PROCESSORS",
        "PROCESSOR_ARCHITECTURE",
        "OS",
        "SYSTEMDRIVE",
        "PROGRAMFILES",
        "PROGRAMFILES(X86)",
        "PROGRAMDATA",
        "COMMONPROGRAMFILES",
        "COMMONPROGRAMFILES(X86)",
        "PUBLIC",
        "ALLUSERSPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        "USERPROFILE",
        "RUNNER_TEMP",
    ]
    env = {}
    for key in keep:
        if key in os.environ:
            env[key] = os.environ[key]

    env["TEMP"] = str(tmp)
    env["TMP"] = str(tmp)
    env["APPDATA"] = str(appdata)
    env["LOCALAPPDATA"] = str(localappdata)
    env["RUNNER_TEMP"] = os.environ["RUNNER_TEMP"]

    for key in (
        "GITHUB_TOKEN",
        "GH_TOKEN",
        "ACTIONS_RUNTIME_TOKEN",
        "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
        "NODE_OPTIONS",
        "ELECTRON_RUN_AS_NODE",
    ):
        env.pop(key, None)
    return env


def safe_emit_child_lines(raw):
    try:
        text = raw.decode("ascii", "ignore")
    except Exception:
        return
    pattern = re.compile(r"^(?:G_[A-Za-z0-9 _=.,+\-]{1,240}|H [A-Za-z0-9 _=.,+\-]{1,240})$")
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if "\\" in line or "/" in line or ":" in line:
            continue
        if pattern.match(line):
            emit(line)


def terminate_tree(pid, timeout=5):
    try:
        root = psutil.Process(pid)
    except psutil.NoSuchProcess:
        return True
    except Exception:
        return False
    procs = {}
    collect_error = [False]

    def collect():
        candidates = [root]
        try:
            candidates.extend(root.children(recursive=True))
        except (psutil.NoSuchProcess, psutil.ZombieProcess):
            pass
        except Exception:
            collect_error[0] = True
        for proc in list(procs.values()) + candidates:
            try:
                procs[(proc.pid, proc.create_time())] = proc
                for child in proc.children(recursive=True):
                    procs[(child.pid, child.create_time())] = child
            except (psutil.NoSuchProcess, psutil.ZombieProcess):
                pass
            except Exception:
                collect_error[0] = True

    def alive_exists():
        for proc in list(procs.values()):
            try:
                if proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE:
                    return True
            except psutil.NoSuchProcess:
                pass
            except Exception:
                return True
        return False

    collect()
    for proc in reversed(list(procs.values())):
        try:
            proc.terminate()
        except (psutil.NoSuchProcess, psutil.ZombieProcess):
            pass
        except Exception:
            pass
    deadline = time.time() + timeout
    while time.time() < deadline:
        collect()
        if not collect_error[0] and not alive_exists():
            return True
        time.sleep(0.1)
    collect()
    for proc in list(procs.values()):
        try:
            proc.kill()
        except (psutil.NoSuchProcess, psutil.ZombieProcess):
            pass
        except Exception:
            pass
    deadline = time.time() + timeout
    while time.time() < deadline:
        collect()
        if not collect_error[0] and not alive_exists():
            return True
        for proc in list(procs.values()):
            try:
                if proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE:
                    proc.kill()
            except (psutil.NoSuchProcess, psutil.ZombieProcess):
                pass
            except Exception:
                pass
        time.sleep(0.1)
    collect()
    return not collect_error[0] and not alive_exists()


def product_processes(install_dir):
    result = []
    if install_dir is None:
        return result
    try:
        root = os.path.normcase(os.path.abspath(str(install_dir.resolve())))
    except Exception:
        root = os.path.normcase(os.path.abspath(str(install_dir)))
    prefix = root + os.sep
    for proc in psutil.process_iter(["pid", "exe"]):
        try:
            exe = proc.info.get("exe")
            if not exe:
                continue
            norm = os.path.normcase(os.path.abspath(exe))
            if norm == root or norm.startswith(prefix):
                result.append(proc)
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
            pass
    return result


def find_backend_pids(install_dir, backend_exe):
    target = os.path.normcase(os.path.abspath(str(backend_exe)))
    result = []
    for proc in product_processes(install_dir):
        try:
            exe = proc.info.get("exe")
            if exe and os.path.normcase(os.path.abspath(exe)) == target:
                result.append(proc.pid)
        except Exception:
            pass
    return result


def app_tree_pids(main_pid):
    pids = {main_pid}
    try:
        root = psutil.Process(main_pid)
        for child in root.children(recursive=True):
            pids.add(child.pid)
    except Exception:
        pass
    return pids


def tcp_connections():
    return psutil.net_connections(kind="tcp")


def record_listen_ports(pids):
    ports = set()
    for conn in tcp_connections():
        try:
            if conn.status != psutil.CONN_LISTEN:
                continue
            if conn.pid in pids and conn.laddr and conn.laddr.port:
                ports.add(conn.laddr.port)
        except Exception:
            pass
    return ports


def wait_ports_stopped(ports, timeout):
    if not ports:
        return True
    deadline = time.time() + timeout
    while time.time() < deadline:
        active = False
        for conn in tcp_connections():
            try:
                if conn.status == psutil.CONN_LISTEN and conn.laddr and conn.laddr.port in ports:
                    active = True
                    break
            except Exception:
                return False
        if not active:
            return True
        time.sleep(0.2)
    return False


def port_listening(port):
    for conn in tcp_connections():
        try:
            if conn.status == psutil.CONN_LISTEN and conn.laddr and conn.laddr.port == port:
                return True
        except Exception:
            pass
    return False


def cdp_established_count(port):
    count = 0
    for conn in tcp_connections():
        try:
            if conn.status != psutil.CONN_ESTABLISHED:
                continue
            local_port = conn.laddr.port if conn.laddr else None
            remote_port = conn.raddr.port if conn.raddr else None
            if local_port == port or remote_port == port:
                count += 1
        except Exception:
            pass
    return count


def wait_no_cdp(port, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if cdp_established_count(port) == 0:
            return True
        time.sleep(0.2)
    return False


def free_port():
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])
    finally:
        sock.close()


def download_installer(cell):
    candidate = Path(__file__).resolve().parents[2] / "dist" / "Moyu-0.1.17-win-x64.exe"
    if candidate.is_symlink() or not candidate.is_file():
        fail("INSTALLER_SOURCE")
    source_digest = hashlib.sha256()
    with open(candidate, "rb") as handle:
        while True:
            chunk = handle.read(1 << 20)
            if not chunk:
                break
            source_digest.update(chunk)
    source_sha = source_digest.hexdigest().lower()
    expected = os.environ.get("MOYU_FIT_SHA256", "").strip().lower()
    if not expected or source_sha != expected:
        fail("INSTALLER_SHA")
    if source_sha == INSTALLER_SHA256:
        fail("INSTALLER_FIXED_SHA")
    installer = cell / "installer.exe"
    if installer.exists() or installer.is_symlink():
        fail("INSTALLER_TARGET")
    try:
        with open(candidate, "rb") as source:
            with open(installer, "xb") as target:
                shutil.copyfileobj(source, target)
    except FileExistsError:
        fail("INSTALLER_TARGET")
    copy_digest = hashlib.sha256()
    with open(installer, "rb") as handle:
        while True:
            chunk = handle.read(1 << 20)
            if not chunk:
                break
            copy_digest.update(chunk)
    copy_sha = copy_digest.hexdigest().lower()
    if copy_sha != source_sha or copy_sha != expected:
        fail("INSTALLER_COPY_SHA")
    if copy_sha == INSTALLER_SHA256:
        fail("INSTALLER_FIXED_SHA")
    total = installer.stat().st_size
    if total <= 0:
        fail("INSTALLER_SIZE")
    emit(f"WIN_INSTALLER_OK size={total} sha256={copy_sha}")
    return installer


def track_popen(proc):
    global ACTIVE_CHILD
    ACTIVE_CHILD = proc
    TRACKED_POPENS.append(proc)


def track_process(proc, create_time=None):
    try:
        pid = int(getattr(proc, "pid", proc))
        if create_time is None:
            create_time = proc.create_time()
        if create_time is None:
            return False
        item = (pid, float(create_time))
    except Exception:
        return False
    if item not in TRACKED_PROCESSES:
        TRACKED_PROCESSES.append(item)
    return True


def run_installer(installer, install_dir, cell):
    global ACTIVE_CHILD
    if install_dir.exists():
        fail("INSTALL_DIR_EXISTS")
    text = str(install_dir)
    if '"' in text or " " in text or "\t" in text or text.endswith("\\"):
        fail("INSTALL_PATH")
    args = [str(installer), "/S", "/currentuser", f"/D={text}"]
    env = make_env(cell)
    proc = subprocess.Popen(
        args,
        cwd=str(cell),
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        shell=False,
        creationflags=CREATE_NO_WINDOW,
    )
    track_popen(proc)
    try:
        proc.wait(timeout=180)
    except subprocess.TimeoutExpired:
        if terminate_tree(proc.pid) is False:
            emit(f"WIN_CLEANUP_FAIL stage={CURRENT_STAGE} code=TERMINATE_TREE")
        ACTIVE_CHILD = None
        fail("INSTALL_TIMEOUT")
    ACTIVE_CHILD = None
    if proc.returncode != 0:
        fail(f"INSTALL_RC_{proc.returncode}")
    deadline = time.time() + 30
    while time.time() < deadline and not install_dir.is_dir():
        time.sleep(0.2)
    if not install_dir.is_dir():
        fail("INSTALL_DIR_MISSING")


def find_app_exe(install_dir):
    candidates = []
    for entry in install_dir.iterdir():
        try:
            if not entry.is_file() or entry.suffix.lower() != ".exe":
                continue
            name = entry.name.lower()
            if "uninstall" in name or LABEL_UNINSTALL in entry.name:
                continue
            if name == "elevate.exe":
                continue
            candidates.append(entry)
        except Exception:
            pass
    if not candidates:
        fail("APP_EXE_MISSING")
    candidates.sort(key=lambda item: item.stat().st_size, reverse=True)
    return candidates[0]


def get_file_version_tuple(path):
    try:
        info = win32api.GetFileVersionInfo(str(path), "\\")
        if isinstance(info, dict):
            ms = info.get("FileVersionMS")
            ls = info.get("FileVersionLS")
            if ms is not None and ls is not None:
                return (
                    (int(ms) >> 16) & 0xFFFF,
                    int(ms) & 0xFFFF,
                    (int(ls) >> 16) & 0xFFFF,
                    int(ls) & 0xFFFF,
                )
        elif isinstance(info, (bytes, bytearray)) and len(info) >= 16:
            signature = struct.unpack_from("<I", info, 0)[0]
            if signature == 0xFEEF04BD:
                ms, ls = struct.unpack_from("<II", info, 8)
                return (
                    (ms >> 16) & 0xFFFF,
                    ms & 0xFFFF,
                    (ls >> 16) & 0xFFFF,
                    ls & 0xFFFF,
                )
    except Exception:
        pass

    try:
        trans = win32api.GetFileVersionInfo(str(path), r"\VarFileInfo\Translation")
        pairs = []
        if isinstance(trans, (bytes, bytearray)) and len(trans) >= 4:
            for offset in range(0, len(trans) - 3, 4):
                pairs.append(struct.unpack_from("<HH", trans, offset))
        elif isinstance(trans, (tuple, list)):
            for item in trans:
                if isinstance(item, (tuple, list)) and len(item) >= 2:
                    pairs.append((item[0], item[1]))
                elif isinstance(item, int) and len(trans) >= 2:
                    pairs.append((trans[0], trans[1]))
                    break
        for lang, codepage in pairs:
            for key in ("FileVersion", "ProductVersion"):
                block = f"\\StringFileInfo\\{lang:04X}{codepage:04X}\\{key}"
                value = win32api.GetFileVersionInfo(str(path), block)
                if isinstance(value, (bytes, bytearray)):
                    value = value.decode("ascii", "ignore")
                if value:
                    match = re.match(r"(\d+)\.(\d+)\.(\d+)", str(value))
                    if match:
                        return (
                            int(match.group(1)),
                            int(match.group(2)),
                            int(match.group(3)),
                            0,
                        )
    except Exception:
        pass
    return None


def verify_install(install_dir):
    app_exe = find_app_exe(install_dir)
    backend_exe = install_dir / "resources" / "backend" / "moyu-service.exe"
    if not backend_exe.is_file():
        fail("BACKEND_EXE_MISSING")
    version = get_file_version_tuple(app_exe)
    if not version or version[:3] != EXPECTED_VERSION:
        fail("VERSION_MISMATCH")
    try:
        root = os.path.normcase(os.path.abspath(str(install_dir.resolve())))
        exe = os.path.normcase(os.path.abspath(str(app_exe.resolve())))
        if not exe.startswith(root + os.sep):
            fail("APP_PATH")
    except Failure:
        raise
    except Exception:
        fail("APP_PATH")
    emit("WIN_INSTALLED version=0.1.17")
    return app_exe, backend_exe


def find_main_window(main_pid):
    candidates = []

    def callback(hwnd, _):
        try:
            if not win32gui.IsWindowVisible(hwnd):
                return True
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            if pid != main_pid:
                return True
            cls = win32gui.GetClassName(hwnd)
            rect = win32gui.GetWindowRect(hwnd)
            width = rect[2] - rect[0]
            height = rect[3] - rect[1]
            if width < 200 or height < 150:
                return True
            if not cls.startswith("Chrome_WidgetWin"):
                return True
            if win32gui.GetWindow(hwnd, win32con.GW_OWNER) != 0:
                return True
            candidates.append(hwnd)
        except Exception:
            pass
        return True

    win32gui.EnumWindows(callback, None)
    if len(candidates) != 1:
        return None
    return candidates[0]


def _require_unique_foreground_main(hwnd, pid):
    if find_main_window(pid) != hwnd:
        fail('MAIN_WINDOW_NOT_UNIQUE')
    if int(win32gui.GetForegroundWindow()) != int(hwnd):
        fail('WINDOW_NOT_FOREGROUND')


def wait_main_window(main_pid, proc, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if proc.poll() is not None:
            fail("APP_EXIT_EARLY")
        hwnd = find_main_window(main_pid)
        if hwnd:
            return hwnd
        time.sleep(0.5)
    fail("WINDOW_MISSING")


def wait_backend(install_dir, backend_exe, proc, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if proc.poll() is not None:
            fail("APP_EXIT_EARLY")
        pids = find_backend_pids(install_dir, backend_exe)
        if pids:
            return pids
        time.sleep(0.5)
    fail("BACKEND_MISSING")


def wait_debug_listener(port, main_pid, proc, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if proc.poll() is not None:
            fail("APP_EXIT_EARLY")
        tree = app_tree_pids(main_pid)
        for conn in tcp_connections():
            try:
                if conn.status != psutil.CONN_LISTEN:
                    continue
                if not conn.laddr or conn.laddr.port != port:
                    continue
                if conn.pid not in tree:
                    fail("DEBUG_PORT_OWNER")
                if conn.laddr.ip not in ("127.0.0.1", "::ffff:127.0.0.1"):
                    fail("DEBUG_PORT_BIND")
                return
            except Failure:
                raise
            except Exception:
                pass
        time.sleep(0.5)
    fail("DEBUG_PORT_MISSING")


def bind_backend(main_proc, pids, install_dir, backend_exe):
    try:
        ids = list(pids)
        if len(ids) != 1 or set(ids) != set(find_backend_pids(install_dir, backend_exe)):
            fail("BACKEND_ID")
        proc = psutil.Process(ids[0])
        if os.path.normcase(os.path.abspath(proc.exe())) != os.path.normcase(os.path.abspath(str(backend_exe))):
            fail("BACKEND_ID")
        if proc.ppid() != main_proc.pid:
            fail("BACKEND_ID")
        ports = record_listen_ports(ids)
        if not ports:
            fail("BACKEND_PORT")
        return proc, proc.create_time(), ports
    except Failure:
        raise
    except Exception:
        fail("BACKEND_ID")


def _visible_rect(hwnd):
    rect = W.RECT()
    try:
        if ctypes.windll.dwmapi.DwmGetWindowAttribute(hwnd, 9, ctypes.byref(rect), ctypes.sizeof(rect)) == 0:
            if rect.right > rect.left and rect.bottom > rect.top:
                return (rect.left, rect.top, rect.right, rect.bottom)
    except Exception:
        pass
    return win32gui.GetWindowRect(hwnd)


def _check_fit(hwnd, launch_index):
    work = W.RECT()
    ctypes.windll.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(work), 0)
    work_rect = (work.left, work.top, work.right, work.bottom)
    visible = _visible_rect(hwnd)
    work_w = work_rect[2] - work_rect[0]
    work_h = work_rect[3] - work_rect[1]
    win_w = visible[2] - visible[0]
    win_h = visible[3] - visible[1]
    tol = 2
    fits = int(
        work_w > 0 and work_h > 0 and win_w > 0 and win_h > 0
        and win32gui.IsWindow(hwnd)
        and win32gui.IsWindowVisible(hwnd)
        and not win32gui.IsIconic(hwnd)
        and visible[0] >= work_rect[0] - tol
        and visible[1] >= work_rect[1] - tol
        and visible[2] <= work_rect[2] + tol
        and visible[3] <= work_rect[3] + tol
        and _close_region_on_screen(visible, work_rect)
    )
    emit(f"WIN_FIT launch={launch_index} work_w={work_w} work_h={work_h} window_w={win_w} window_h={win_h} fits={fits}")
    if not fits:
        fail('WINDOW_FIT')


def launch_and_wait(app_exe, install_dir, backend_exe, cell, launch_index):
    port = free_port()
    TRACKED_PORTS.add(port)
    env = make_env(cell)
    args = [
        str(app_exe),
        f"--remote-debugging-port={port}",
        "--remote-debugging-address=127.0.0.1",
    ]
    proc = subprocess.Popen(
        args,
        cwd=str(install_dir),
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        shell=False,
    )
    track_popen(proc)
    hwnd = wait_main_window(proc.pid, proc, 120)
    _check_fit(hwnd, launch_index)
    backend_pids = wait_backend(install_dir, backend_exe, proc, 120)
    backend_proc, backend_create_time, backend_ports = bind_backend(proc, backend_pids, install_dir, backend_exe)
    if not track_process(backend_proc, backend_create_time):
        fail("TRACK_PROCESS")
    for tracked_port in (backend_ports or ()):
        if tracked_port is not None:
            TRACKED_PORTS.add(int(tracked_port))
    wait_debug_listener(port, proc.pid, proc, 120)
    emit(
        f"WIN_LAUNCH launch={launch_index} port={port} main_ok=1 hwnd_ok=1 backend_ok=1 debug_ok=1"
    )
    return {
        "proc": proc,
        "pid": proc.pid,
        "hwnd": hwnd,
        "port": port,
        "backend_pids": backend_pids,
        "backend_proc": backend_proc,
        "backend_create_time": backend_create_time,
        "backend_ports": backend_ports,
    }


def run_g(phase, ctx, cell, case_cjs, node_exe):
    global ACTIVE_CHILD
    env = make_env(cell)
    args = [
        node_exe,
        str(case_cjs),
        phase,
        str(ctx["port"]),
        str(ctx["pid"]),
        str(ctx["hwnd"]),
    ]
    start = time.monotonic()
    proc = subprocess.Popen(
        args,
        cwd=str(cell),
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        shell=False,
        creationflags=CREATE_NO_WINDOW,
    )
    track_popen(proc)
    try:
        out, err = proc.communicate(timeout=PHASE_TIMEOUT)
    except subprocess.TimeoutExpired:
        if terminate_tree(proc.pid) is False:
            emit(f"WIN_CLEANUP_FAIL stage={CURRENT_STAGE} code=TERMINATE_TREE")
        try:
            out, err = proc.communicate(timeout=5)
        except Exception:
            out, err = b"", b""
        ACTIVE_CHILD = None
        safe_emit_child_lines(out)
        safe_emit_child_lines(err)
        fail("G_TIMEOUT")
    ACTIVE_CHILD = None
    safe_emit_child_lines(out)
    safe_emit_child_lines(err)
    rc = proc.returncode
    if rc != 0:
        fail(f"G_RC_{rc}")
    stdout_text = out.decode("ascii", "strict")
    stdout_lines = stdout_text.splitlines()
    marker = f"WIN_PHASE_OK={phase}"
    if not stdout_lines or stdout_lines[-1] != marker or sum(line == marker for line in stdout_lines) != 1:
        fail("G_STDOUT")
    phase_prefix = f"H PHASE phase={phase} "
    if not any(line.startswith(phase_prefix) and re.search(r"(?:^| )ok=1(?: |$)", line) for line in stdout_lines[:-1]):
        fail("G_PHASE_EVIDENCE")
    if not wait_no_cdp(ctx["port"], 10):
        fail("CDP_CLIENT")
    duration_ms = int((time.monotonic() - start) * 1000)
    emit(
        f"WIN_G_OK phase={phase} rc=0 duration_ms={duration_ms} stdout_ok=1 cdp_clients=0"
    )


HTCLOSE = 20

_SEND_MESSAGE_TIMEOUT = ctypes.windll.user32.SendMessageTimeoutW
_SEND_MESSAGE_TIMEOUT.argtypes = [
    ctypes.c_void_p,
    ctypes.c_uint,
    ctypes.c_size_t,
    ctypes.c_ssize_t,
    ctypes.c_uint,
    ctypes.c_uint,
    ctypes.POINTER(ctypes.c_ssize_t),
]
_SEND_MESSAGE_TIMEOUT.restype = ctypes.c_ssize_t


def _virtual_screen_rect():
    left = int(win32api.GetSystemMetrics(76))
    top = int(win32api.GetSystemMetrics(77))
    width = int(win32api.GetSystemMetrics(78))
    height = int(win32api.GetSystemMetrics(79))
    if width <= 0 or height <= 0:
        fail('VIRTUAL_SCREEN')
    return left, top, left + width, top + height


def _window_on_screen(rect, bounds):
    left, top, right, bottom = rect
    virtual_left, virtual_top, virtual_right, virtual_bottom = bounds
    if right <= left or bottom <= top:
        return False
    return (
        left >= virtual_left
        and top >= virtual_top
        and right <= virtual_right
        and bottom <= virtual_bottom
    )


def _close_region_on_screen(rect, bounds):
    left, top, right, bottom = rect
    virtual_left, virtual_top, virtual_right, virtual_bottom = bounds
    if right <= left or bottom <= top:
        return False
    region_left = max(left, right - 280)
    region_top = top
    region_right = right
    region_bottom = min(bottom, top + 160)
    if region_right <= region_left or region_bottom <= region_top:
        return False
    return (
        region_left >= virtual_left
        and region_top >= virtual_top
        and region_right <= virtual_right
        and region_bottom <= virtual_bottom
    )


def _window_visibility_metrics(hwnd, bounds):
    left, top, right, bottom = _visible_rect(hwnd)
    virtual_left, virtual_top, virtual_right, virtual_bottom = bounds
    return (
        f'screen_w={virtual_right - virtual_left} '
        f'screen_h={virtual_bottom - virtual_top} '
        f'window_w={right - left} window_h={bottom - top} '
        f'full_window_visible={int(_window_on_screen((left, top, right, bottom), bounds))} '
        f'close_area_visible={int(_close_region_on_screen((left, top, right, bottom), bounds))}'
    )


def _ensure_close_region_visible(hwnd):
    if not win32gui.IsWindow(hwnd):
        fail('WINDOW_GONE')
    if win32gui.IsIconic(hwnd):
        fail('WINDOW_MINIMIZED')
    if not win32gui.IsWindowVisible(hwnd):
        fail('WINDOW_NOT_VISIBLE')
    bounds = _virtual_screen_rect()
    rect = _visible_rect(hwnd)
    if rect[2] <= rect[0] or rect[3] <= rect[1]:
        fail('WINDOW_BOUNDS')
    if not _window_on_screen(rect, bounds):
        fail('WINDOW_NOT_VISIBLE')
    if not _close_region_on_screen(rect, bounds):
        fail('CLOSE_REGION_NOT_VISIBLE')


def _nchittest_point(hwnd, x, y):
    lparam = ((int(y) & 0xFFFF) << 16) | (int(x) & 0xFFFF)
    result = ctypes.c_ssize_t(0)
    try:
        ok = _SEND_MESSAGE_TIMEOUT(
            ctypes.c_void_p(int(hwnd)),
            win32con.WM_NCHITTEST,
            0,
            lparam,
            0x0002,
            250,
            ctypes.byref(result),
        )
    except Exception:
        fail('NATIVE_HITTEST')
    if not ok:
        fail('NATIVE_HITTEST_TIMEOUT')
    return int(result.value)


def _find_native_close_point(hwnd, bounds):
    left, top, right, bottom = win32gui.GetWindowRect(hwnd)
    width = right - left
    height = bottom - top
    if width < 40 or height < 16:
        return None
    span_width = min(width, 180)
    span_height = min(height, 80)
    min_x = right - span_width
    max_x = right - 2
    min_y = top + 2
    max_y = min(bottom - 2, top + span_height)
    if max_x < min_x or max_y < min_y:
        return None
    virtual_left, virtual_top, virtual_right, virtual_bottom = bounds
    deadline = time.monotonic() + 0.3
    hits = []
    timed_out = False
    for y in range(min_y, max_y + 1, 3):
        for x in range(max_x, min_x - 1, -3):
            if time.monotonic() >= deadline:
                timed_out = True
                break
            if not (virtual_left <= x < virtual_right and virtual_top <= y < virtual_bottom):
                continue
            if _nchittest_point(hwnd, x, y) == HTCLOSE:
                hits.append((x, y))
        if timed_out:
            break
    if not hits:
        return None
    center_x = sum(point[0] for point in hits) // len(hits)
    center_y = sum(point[1] for point in hits) // len(hits)
    return min(
        hits,
        key=lambda point: (point[0] - center_x) ** 2 + (point[1] - center_y) ** 2,
    )


def _inspect_uia_close_buttons(window):
    try:
        titlebars = window.descendants(control_type='TitleBar')
    except Exception:
        fail('TITLEBAR_QUERY')
    titlebar_count = len(titlebars)
    visible_titlebars = []
    for titlebar in titlebars:
        try:
            if bool(titlebar.is_visible()) and bool(titlebar.is_enabled()):
                visible_titlebars.append(titlebar)
        except Exception:
            fail('TITLEBAR_STATE')
    seen = set()
    buttons = []
    for titlebar in visible_titlebars:
        try:
            found = titlebar.descendants(control_type='Button')
        except Exception:
            fail('CLOSE_QUERY')
        for button in found:
            key = None
            try:
                runtime_id = button.element_info.runtime_id
                if runtime_id is not None:
                    key = ('runtime', tuple(runtime_id))
            except Exception:
                key = None
            if key is None:
                try:
                    rect = button.rectangle()
                    automation_id = button.element_info.automation_id or ''
                    key = (
                        'rect',
                        automation_id,
                        int(rect.left),
                        int(rect.top),
                        int(rect.right),
                        int(rect.bottom),
                    )
                except Exception:
                    key = ('object', id(button))
            if key in seen:
                continue
            seen.add(key)
            buttons.append(button)
    close_buttons = []
    for button in buttons:
        try:
            automation_id = button.element_info.automation_id or ''
        except Exception:
            automation_id = ''
        if automation_id == 'Close':
            close_buttons.append(button)
    return close_buttons, titlebar_count, len(visible_titlebars), len(buttons)


def _validate_uia_close_button(button, hwnd, expected_pid, window_rect, bounds):
    try:
        visible = bool(button.is_visible())
        enabled = bool(button.is_enabled())
        rect = button.rectangle()
        element_pid = int(button.element_info.process_id)
    except Exception:
        fail('TITLEBAR_CLOSE_STATE')
    if not visible or not enabled:
        fail('TITLEBAR_CLOSE_STATE')
    if element_pid != expected_pid:
        fail('TITLEBAR_CLOSE_PID')
    left = int(rect.left)
    top = int(rect.top)
    right = int(rect.right)
    bottom = int(rect.bottom)
    if right <= left or bottom <= top:
        fail('TITLEBAR_CLOSE_STATE')
    win_left, win_top, win_right, win_bottom = window_rect
    if (
        left < win_left - 2
        or top < win_top - 2
        or right > win_right + 2
        or bottom > win_bottom + 2
    ):
        fail('TITLEBAR_CLOSE_POSITION')
    if (
        left < max(win_left, win_right - 280)
        or top < win_top - 2
        or bottom > min(win_bottom, win_top + 160)
        or right > win_right + 2
    ):
        fail('TITLEBAR_CLOSE_POSITION')
    virtual_left, virtual_top, virtual_right, virtual_bottom = bounds
    if (
        left < virtual_left
        or top < virtual_top
        or right > virtual_right
        or bottom > virtual_bottom
    ):
        fail('TITLEBAR_CLOSE_SCREEN_BOUNDS')


def _validate_native_close_point(hwnd, expected_pid, proc, point, bounds):
    x, y = int(point[0]), int(point[1])
    if not hwnd or not win32gui.IsWindow(hwnd):
        fail('WINDOW_CHANGED')
    try:
        if proc is not None and proc.poll() is not None:
            fail('PROCESS_GONE')
    except Failure:
        raise
    except Exception:
        fail('PROCESS_CHECK')
    if not win32gui.IsWindowVisible(hwnd) or not win32gui.IsWindowEnabled(hwnd):
        fail('WINDOW_STATE_CHANGED')
    if win32gui.IsIconic(hwnd):
        fail('WINDOW_MINIMIZED')
    _, actual_pid = win32process.GetWindowThreadProcessId(hwnd)
    if actual_pid != expected_pid:
        fail('WINDOW_PID_CHANGED')
    if win32gui.GetWindow(hwnd, win32con.GW_OWNER) != 0 or win32gui.GetParent(hwnd) != 0:
        fail('WINDOW_OWNER_CHANGED')
    virtual_left, virtual_top, virtual_right, virtual_bottom = bounds
    if not (virtual_left <= x < virtual_right and virtual_top <= y < virtual_bottom):
        fail('CLOSE_POINT_SCREEN_BOUNDS')
    window_rect = _visible_rect(hwnd)
    if not _close_region_on_screen(window_rect, bounds):
        fail('CLOSE_REGION_NOT_VISIBLE')
    win_left, win_top, win_right, win_bottom = window_rect
    if not (win_left <= x < win_right and win_top <= y < win_bottom):
        fail('CLOSE_POINT_WINDOW_BOUNDS')
    if x < max(win_left, win_right - 280) or y > min(win_bottom, win_top + 160):
        fail('CLOSE_POINT_REGION')
    if int(win32gui.GetForegroundWindow()) != int(hwnd):
        fail('WINDOW_NOT_FOREGROUND')
    if _nchittest_point(hwnd, x, y) != HTCLOSE:
        fail('NATIVE_HIT_CHANGED')
    hit_hwnd = win32gui.WindowFromPoint((x, y))
    if not hit_hwnd or int(hit_hwnd) != int(hwnd):
        fail('CLOSE_POINT_OCCLUDED')
    _, hit_pid = win32process.GetWindowThreadProcessId(hit_hwnd)
    if hit_pid != expected_pid:
        fail('CLOSE_POINT_PID')


def _real_click_native_close(hwnd, expected_pid, proc, point):
    try:
        if int(win32gui.GetForegroundWindow()) != int(hwnd):
            win32gui.SetForegroundWindow(hwnd)
    except Exception:
        pass
    deadline = time.monotonic() + 1.0
    while (
        int(win32gui.GetForegroundWindow()) != int(hwnd)
        and time.monotonic() < deadline
    ):
        time.sleep(0.05)
    _require_unique_foreground_main(hwnd, expected_pid)
    bounds = _virtual_screen_rect()
    _validate_native_close_point(hwnd, expected_pid, proc, point, bounds)
    try:
        win32api.SetCursorPos((int(point[0]), int(point[1])))
    except Exception:
        fail('CURSOR_MOVE')
    _validate_native_close_point(hwnd, expected_pid, proc, point, bounds)
    _require_unique_foreground_main(hwnd, expected_pid)
    try:
        cursor = win32api.GetCursorPos()
    except Exception:
        fail('CURSOR_POSITION')
    if tuple(cursor) != (int(point[0]), int(point[1])):
        fail('CURSOR_POSITION')
    try:
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
        time.sleep(0.05)
    except Exception:
        fail('MOUSE_DOWN')
    finally:
        try:
            win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
        except Exception:
            fail('MOUSE_UP')


def trigger_close(ctx):
    hwnd = ctx.get('hwnd')
    expected_pid = ctx.get('pid')
    proc = ctx.get('proc')
    if not hwnd or not win32gui.IsWindow(hwnd):
        fail('WINDOW_GONE')
    if not expected_pid or expected_pid <= 0:
        fail('MAIN_PID_INVALID')
    try:
        if proc is not None and proc.poll() is not None:
            fail('PROCESS_GONE')
    except Failure:
        raise
    except Exception:
        fail('PROCESS_CHECK')
    _, actual_pid = win32process.GetWindowThreadProcessId(hwnd)
    if actual_pid != expected_pid:
        fail('WINDOW_PID')
    if not win32gui.IsWindowVisible(hwnd):
        fail('WINDOW_NOT_VISIBLE')
    if not win32gui.IsWindowEnabled(hwnd):
        fail('WINDOW_DISABLED')
    if win32gui.GetWindow(hwnd, win32con.GW_OWNER) != 0 or win32gui.GetParent(hwnd) != 0:
        fail('WINDOW_NOT_MAIN')
    _ensure_close_region_visible(hwnd)
    if not win32gui.IsWindow(hwnd) or not win32gui.IsWindowVisible(hwnd) or not win32gui.IsWindowEnabled(hwnd):
        fail('WINDOW_CHANGED')
    try:
        if proc is not None and proc.poll() is not None:
            fail('PROCESS_GONE')
    except Failure:
        raise
    except Exception:
        fail('PROCESS_CHECK')
    _, actual_pid = win32process.GetWindowThreadProcessId(hwnd)
    if actual_pid != expected_pid:
        fail('WINDOW_PID_CHANGED')
    if win32gui.GetWindow(hwnd, win32con.GW_OWNER) != 0 or win32gui.GetParent(hwnd) != 0:
        fail('WINDOW_OWNER_CHANGED')
    if UiaDesktop is None:
        fail('UIA_UNAVAILABLE')
    try:
        desktop = UiaDesktop(backend='uia')
        window = desktop.window(handle=hwnd)
    except Exception:
        fail('UIA_INIT')
    if not window.exists(timeout=1):
        fail('UIA_WINDOW_MISSING')
    try:
        if not window.is_visible() or not window.is_enabled():
            fail('UIA_WINDOW_STATE')
    except Failure:
        raise
    except Exception:
        fail('UIA_WINDOW_STATE')
    try:
        uia_pid = int(window.element_info.process_id)
    except Exception:
        fail('UIA_WINDOW_PID')
    if uia_pid != expected_pid:
        fail('UIA_WINDOW_PID')
    bounds = _virtual_screen_rect()
    native_point = _find_native_close_point(hwnd, bounds)
    native_hit = int(native_point is not None)
    close_buttons, titlebar_count, visible_titlebar_count, button_count = _inspect_uia_close_buttons(window)
    close_id_count = len(close_buttons)
    visibility = _window_visibility_metrics(hwnd, bounds)
    emit(
        f'WIN_CLOSE_DIAG native_hit={native_hit} titlebar_count={titlebar_count} '
        f'titlebar_visible={visible_titlebar_count} titlebar_buttons={button_count} '
        f'close_id_count={close_id_count} {visibility}'
    )
    if close_id_count > 1:
        fail('TITLEBAR_CLOSE_COUNT')
    if close_id_count == 1:
        button = close_buttons[0]
        window_rect = win32gui.GetWindowRect(hwnd)
        _validate_uia_close_button(button, hwnd, expected_pid, window_rect, bounds)
        try:
            if proc is not None and proc.poll() is not None:
                fail('PROCESS_GONE')
        except Failure:
            raise
        except Exception:
            fail('PROCESS_CHECK')
        if not win32gui.IsWindow(hwnd) or not win32gui.IsWindowVisible(hwnd) or not win32gui.IsWindowEnabled(hwnd):
            fail('WINDOW_CHANGED')
        _, actual_pid = win32process.GetWindowThreadProcessId(hwnd)
        if actual_pid != expected_pid:
            fail('WINDOW_PID_CHANGED')
        if win32gui.GetWindow(hwnd, win32con.GW_OWNER) != 0 or win32gui.GetParent(hwnd) != 0:
            fail('WINDOW_OWNER_CHANGED')
        try:
            top_hwnd = int(button.top_level_window().handle)
        except Exception:
            fail('TITLEBAR_TOPLEVEL')
        if top_hwnd != int(hwnd):
            fail('TITLEBAR_TOPLEVEL')
        _require_unique_foreground_main(hwnd, expected_pid)
        try:
            button.invoke()
        except Exception:
            fail('TITLEBAR_INVOKE')
        emit(
            f'WIN_CLOSE method=UIA_INVOKE hwnd_ok=1 pid_ok=1 '
            f'titlebar_count={titlebar_count} close_id_count=1 close_ready=1 '
            f'native_hit={native_hit} {visibility}'
        )
        return
    if native_point is None:
        fail('CLOSE_TARGET_UNAVAILABLE')
    _real_click_native_close(hwnd, expected_pid, proc, native_point)
    emit(
        f'WIN_CLOSE method=NATIVE_MOUSE_CLICK hwnd_ok=1 pid_ok=1 '
        f'titlebar_count={titlebar_count} close_id_count=0 close_ready=1 '
        f'native_hit=1 foreground=1 ownership=1 bounds=1 {visibility}'
    )


def find_confirm_dialogs(main_pid, main_hwnd):
    result = []
    errors = []

    def callback(hwnd, _):
        try:
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            if pid != main_pid:
                return True
            if not win32gui.IsWindowVisible(hwnd):
                return True
            if win32gui.GetWindowText(hwnd) != DIALOG_TITLE:
                return True
            if win32gui.GetWindow(hwnd, win32con.GW_OWNER) == main_hwnd:
                result.append(hwnd)
        except Exception:
            errors.append(hwnd)
        return True

    try:
        win32gui.EnumWindows(callback, None)
    except Exception:
        fail('DIALOG_ENUM_FAILED')
    if errors:
        fail('DIALOG_ENUM_FAILED')
    return result


def wait_confirm_dialog(main_pid, main_hwnd, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        dialogs = find_confirm_dialogs(main_pid, main_hwnd)
        if len(dialogs) > 1:
            fail("DIALOG_DUP")
        if len(dialogs) == 1:
            return dialogs[0]
        time.sleep(0.2)
    fail("DIALOG_MISSING")


def uia_reaches_hwnd(c, h):
    try:
        p = c.parent()
        for _ in range(32):
            if p is None:
                return False
            if getattr(p.element_info, 'handle', None) == h:
                return True
            p = p.parent()
    except Exception:
        raise
    return False


def dialog_buttons_uia(dialog_hwnd):
    diag = {'controls': 0, 'buttons': 0, 'parent_ok': 0, 'ready': 0, 'errors': 0}
    result = []
    if UiaDesktop is None:
        return result, diag
    try:
        _, dialog_pid = win32process.GetWindowThreadProcessId(dialog_hwnd)
        desktop = UiaDesktop(backend='uia')
        window = desktop.window(handle=dialog_hwnd)
        if not window.exists(timeout=1) or window.process_id() != dialog_pid:
            return result, diag
        for c in window.descendants():
            diag['controls'] += 1
            try:
                ei = c.element_info
                if (getattr(ei, 'control_type', '') or '').lower() != 'button':
                    continue
                diag['buttons'] += 1
                if getattr(ei, 'process_id', None) != dialog_pid and c.process_id() != dialog_pid:
                    continue
                if not uia_reaches_hwnd(c, dialog_hwnd):
                    continue
                diag['parent_ok'] += 1
                if not c.is_visible() or not c.is_enabled():
                    continue
                diag['ready'] += 1
                name = norm_label(c.window_text())
                if name:
                    result.append((name, c))
            except Exception:
                diag['errors'] += 1
    except Exception:
        diag['errors'] += 1
    return result, diag


def dialog_buttons_win32(dialog_hwnd):
    result = []

    def callback(hwnd, _):
        try:
            cls = win32gui.GetClassName(hwnd).lower()
            if cls == 'button' and win32gui.IsWindowVisible(hwnd) and win32gui.IsWindowEnabled(hwnd):
                text = norm_label(win32gui.GetWindowText(hwnd))
                if text:
                    result.append((text, hwnd))
        except Exception:
            pass
        return True

    win32gui.EnumChildWindows(dialog_hwnd, callback, None)
    return result


def validate_and_click_dialog(dialog_hwnd, action, main_pid, main_hwnd):
    if action not in ('continue', 'exit'):
        fail('DIALOG_ACTION')
    stage = 'window'
    diag = {'controls': 0, 'buttons': 0, 'parent_ok': 0, 'ready': 0,
            'uia_continue': 0, 'uia_exit': 0, 'win32_continue': 0, 'win32_exit': 0}
    def fail_diag(code):
        emit('WIN_DIALOG_DIAG stage=%s controls=%s buttons=%s parent_ok=%s ready=%s uia_continue=%s uia_exit=%s win32_continue=%s win32_exit=%s' % (stage, diag['controls'], diag['buttons'], diag['parent_ok'], diag['ready'], diag['uia_continue'], diag['uia_exit'], diag['win32_continue'], diag['win32_exit']))
        fail(code)
    if not win32gui.IsWindow(dialog_hwnd):
        fail_diag('DIALOG_GONE')
    try:
        _, pid = win32process.GetWindowThreadProcessId(dialog_hwnd)
    except Exception:
        fail_diag('DIALOG_QUERY_FAILED')
    if pid != main_pid:
        fail_diag('DIALOG_PID')
    if not win32gui.IsWindowVisible(dialog_hwnd):
        fail_diag('DIALOG_GONE')
    if not win32gui.IsWindowEnabled(dialog_hwnd):
        fail_diag('DIALOG_NOT_READY')
    if win32gui.GetWindow(dialog_hwnd, win32con.GW_OWNER) != main_hwnd:
        fail_diag('DIALOG_OWNER')
    if win32gui.GetWindowText(dialog_hwnd) != DIALOG_TITLE:
        fail_diag('DIALOG_TITLE')
    target = LABEL_CONTINUE if action == 'continue' else LABEL_EXIT
    stage = 'win32_buttons'
    w32_names = [name for name, _ in dialog_buttons_win32(dialog_hwnd)]
    diag['win32_continue'] = w32_names.count(LABEL_CONTINUE)
    diag['win32_exit'] = w32_names.count(LABEL_EXIT)
    stage = 'uia_scan'
    uia_buttons, scan = dialog_buttons_uia(dialog_hwnd)
    diag.update(scan)
    if scan.get('errors'):
        fail_diag('DIALOG_UIA_SCAN')
    uia_names = [name for name, _ in uia_buttons]
    diag['uia_continue'] = uia_names.count(LABEL_CONTINUE)
    diag['uia_exit'] = uia_names.count(LABEL_EXIT)
    stage = 'uia_labels'
    emit('WIN_DIALOG_DIAG stage=%s controls=%s buttons=%s parent_ok=%s ready=%s uia_continue=%s uia_exit=%s win32_continue=%s win32_exit=%s' % (stage, diag['controls'], diag['buttons'], diag['parent_ok'], diag['ready'], diag['uia_continue'], diag['uia_exit'], diag['win32_continue'], diag['win32_exit']))
    if diag['uia_continue'] != 1 or diag['uia_exit'] != 1:
        fail('DIALOG_NOT_READY')
    target_button = None
    for name, button in uia_buttons:
        if name == target:
            target_button = button
            break
    if target_button is None:
        fail_diag('DIALOG_NOT_READY')
    stage = 'uia_state'
    try:
        if norm_label(target_button.window_text()) != target:
            fail_diag('DIALOG_LABEL')
        if target_button.process_id() != pid:
            fail_diag('DIALOG_PID')
        if not uia_reaches_hwnd(target_button, dialog_hwnd):
            fail_diag('DIALOG_OWNER')
        if not target_button.is_visible() or not target_button.is_enabled():
            fail_diag('DIALOG_NOT_READY')
    except Failure:
        raise
    except Exception:
        fail_diag('DIALOG_UIA_STATE')
    stage = 'pre_invoke'
    if not win32gui.IsWindow(dialog_hwnd):
        fail_diag('DIALOG_GONE')
    try:
        _, pid_again = win32process.GetWindowThreadProcessId(dialog_hwnd)
    except Exception:
        fail_diag('DIALOG_QUERY_FAILED')
    if pid_again != main_pid or pid_again != pid:
        fail_diag('DIALOG_PID')
    if not win32gui.IsWindowVisible(dialog_hwnd) or not win32gui.IsWindowEnabled(dialog_hwnd):
        fail_diag('DIALOG_GONE')
    if win32gui.GetWindow(dialog_hwnd, win32con.GW_OWNER) != main_hwnd:
        fail_diag('DIALOG_OWNER')
    if win32gui.GetWindowText(dialog_hwnd) != DIALOG_TITLE:
        fail_diag('DIALOG_TITLE')
    try:
        target_button.invoke()
    except Exception:
        fail_diag('UIA_INVOKE_FAILED')
    return 'UIA_INVOKE'


def handle_confirm_dialog(ctx, action, timeout):
    main_pid = ctx.get('pid')
    main_hwnd = ctx.get('hwnd')
    if not main_pid or not main_hwnd:
        fail('MAIN_CTX')
    dialog_hwnd = wait_confirm_dialog(main_pid, main_hwnd, timeout)
    ready_deadline = time.time() + 5
    method = None
    last = 'DIALOG_NOT_READY'
    while time.time() < ready_deadline:
        dialogs = find_confirm_dialogs(main_pid, main_hwnd)
        if len(dialogs) > 1:
            fail('DIALOG_DUP')
        if len(dialogs) == 0:
            fail('DIALOG_GONE')
        if dialogs[0] != dialog_hwnd:
            fail('DIALOG_CHANGED')
        try:
            method = validate_and_click_dialog(dialog_hwnd, action, main_pid, main_hwnd)
            break
        except Failure as exc:
            last = str(exc)
            if last != 'DIALOG_NOT_READY':
                raise
            time.sleep(0.2)
    if method is None:
        fail(last)
    deadline = time.time() + 10
    while time.time() < deadline:
        try:
            if not win32gui.IsWindow(dialog_hwnd):
                break
        except Exception:
            fail('DIALOG_CLOSE_QUERY')
        time.sleep(0.2)
    else:
        fail('DIALOG_STUCK')
    action_name = 'CONTINUE' if action == 'continue' else 'EXIT'
    emit(f'WIN_DIALOG action={action_name} method={method} owner_exact=1 ok=1')


def wait_exit_no_dialog(ctx, install_dir, start, stage, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if ctx["proc"].poll() is not None:
            verify_exit(ctx, install_dir, start, stage)
            return
        if find_confirm_dialogs(ctx["pid"], ctx["hwnd"]):
            fail("UNEXPECTED_DIALOG")
        time.sleep(0.2)
    fail("EXIT_TIMEOUT")


def wait_exit_after_dialog(ctx, install_dir, start, stage, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if ctx["proc"].poll() is not None:
            verify_exit(ctx, install_dir, start, stage)
            return
        time.sleep(0.2)
    fail("EXIT_TIMEOUT")


def verify_exit(ctx, install_dir, start, stage):
    code = ctx["proc"].returncode
    deadline = time.time() + 30
    while time.time() < deadline:
        if not product_processes(install_dir):
            break
        time.sleep(0.2)
    else:
        fail("RESIDUE_PROC")
    if not wait_ports_stopped(ctx.get("backend_ports", set()), 10):
        fail("BACKEND_PORT")
    if not wait_no_cdp(ctx["port"], 10):
        fail("CDP_CLIENT")
    if port_listening(ctx["port"]):
        fail("DEBUG_PORT")
    duration_ms = int((time.monotonic() - start) * 1000)
    if code != 0:
        fail(f"EXIT_CODE_{code}")
    if duration_ms > 20000:
        emit(f"WIN_EXIT_SLOW stage={stage} duration_ms={duration_ms}")
        fail("EXIT_DURATION")
    emit(
        f"WIN_EXIT_OK stage={stage} code={code} duration_ms={duration_ms} product_procs=0 backend_ports=0 cdp_clients=0"
    )


def check_backend(ctx, install_dir, backend_exe):
    try:
        proc = ctx["backend_proc"]
        if not proc.is_running() or proc.status() == psutil.STATUS_ZOMBIE:
            fail("BACKEND_ID")
        if os.path.normcase(os.path.abspath(proc.exe())) != os.path.normcase(os.path.abspath(str(backend_exe))):
            fail("BACKEND_ID")
        if proc.ppid() != ctx["pid"] or proc.create_time() != ctx["backend_create_time"]:
            fail("BACKEND_ID")
        if set(find_backend_pids(install_dir, backend_exe)) != {proc.pid}:
            fail("BACKEND_ID")
        ports = record_listen_ports([proc.pid])
        if not ports or ports != ctx["backend_ports"]:
            fail("BACKEND_PORT")
        return proc
    except Failure:
        raise
    except Exception:
        fail("BACKEND_ID")


def stop_backend(ctx, install_dir, backend_exe):
    proc = check_backend(ctx, install_dir, backend_exe)
    try:
        proc.terminate()
        proc.wait(timeout=10)
    except psutil.TimeoutExpired:
        check_backend(ctx, install_dir, backend_exe)
        try:
            proc.kill()
            proc.wait(timeout=10)
        except Exception:
            fail("BACKEND_STOP")
    except psutil.NoSuchProcess:
        pass
    except Exception:
        fail("BACKEND_STOP")
    if find_backend_pids(install_dir, backend_exe):
        fail("BACKEND_STOP")
    if not wait_ports_stopped(ctx["backend_ports"], 10):
        fail("BACKEND_PORT")
    if ctx["proc"].poll() is not None:
        fail("APP_DIED")
    emit("WIN_BACKEND_STOPPED count=1 ports=0")


def cleanup_failure():
    global ACTIVE_CHILD
    ACTIVE_CHILD = None
    clean = True
    for proc in list(TRACKED_POPENS):
        try:
            if proc.poll() is None and not terminate_tree(proc.pid):
                clean = False
            proc.wait(timeout=1)
        except subprocess.TimeoutExpired:
            if proc.poll() is None:
                clean = False
        except Exception:
            clean = False
    for pid, create_time in list(TRACKED_PROCESSES):
        try:
            proc = psutil.Process(pid)
            if abs(proc.create_time() - create_time) > 0.01:
                continue
            if proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE:
                if not terminate_tree(pid):
                    clean = False
        except psutil.NoSuchProcess:
            pass
        except Exception:
            clean = False
    if INSTALL_DIR is not None:
        for action in ("terminate", "kill"):
            procs = product_processes(INSTALL_DIR)
            if not procs:
                break
            for proc in procs:
                try:
                    getattr(proc, action)()
                except (psutil.NoSuchProcess, psutil.ZombieProcess):
                    pass
                except Exception:
                    pass
            deadline = time.time() + 5
            while time.time() < deadline:
                if not product_processes(INSTALL_DIR):
                    break
                time.sleep(0.1)
        if product_processes(INSTALL_DIR):
            clean = False
    if not wait_ports_stopped(set(TRACKED_PORTS), 10):
        clean = False
    if not wait_job_only_self(10, "cleanup"):
        clean = False
    return clean


def main():
    global CURRENT_STAGE, INSTALL_DIR
    CURRENT_STAGE = "init"
    init_self_job()
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_OS") != "Windows":
        fail("RUNNER_GUARD")
    runner_environment = os.environ.get("RUNNER_ENVIRONMENT")
    if runner_environment != "github-hosted":
        fail("RUNNER_ENVIRONMENT")
    runner_temp = os.environ.get("RUNNER_TEMP")
    if not runner_temp or not os.path.isabs(runner_temp):
        fail("RUNNER_TEMP")
    runner_root = Path(runner_temp).resolve()

    cell = None
    alphabet = string.ascii_letters + string.digits
    for _ in range(32):
        suffix = "".join(secrets.choice(alphabet) for _ in range(8))
        candidate = runner_root / f"moyu-cell-01-{suffix}"
        try:
            candidate.mkdir()
            cell = candidate
            break
        except FileExistsError:
            continue
    if cell is None:
        fail("CELL_CREATE")

    out = cell / "out"
    out.mkdir()
    for name in ("tmp", "appdata", "localappdata"):
        (cell / name).mkdir()
    if any(out.iterdir()):
        fail("OUT_NOT_EMPTY")
    emit("WIN_ENV_ISOLATED=1")
    real_appdata = os.environ.get("APPDATA")
    real_localappdata = os.environ.get("LOCALAPPDATA")
    if real_appdata and (Path(real_appdata) / "Moyu").exists():
        fail("USER_INSTALL_MOYU")
    if real_localappdata and (Path(real_localappdata) / "Programs" / "墨屿").exists():
        fail("USER_INSTALL_MOYU")

    case_cjs = Path(__file__).resolve().parent / "case.cjs"
    if not case_cjs.is_file():
        fail("CASE_MISSING")
    node_exe = shutil.which("node")
    if not node_exe:
        fail("NODE_MISSING")

    CURRENT_STAGE = "download"
    emit("WIN_STAGE name=download")
    installer = download_installer(cell)

    CURRENT_STAGE = "install"
    emit("WIN_STAGE name=install")
    install_dir = cell / "app"
    INSTALL_DIR = install_dir
    run_installer(installer, install_dir, cell)

    CURRENT_STAGE = "verify_install"
    emit("WIN_STAGE name=verify_install")
    app_exe, backend_exe = verify_install(install_dir)

    CURRENT_STAGE = "launch1"
    emit("WIN_STAGE name=launch1")
    ctx1 = launch_and_wait(app_exe, install_dir, backend_exe, cell, 1)

    CURRENT_STAGE = "seed"
    emit("WIN_STAGE name=seed")
    run_g("seed", ctx1, cell, case_cjs, node_exe)

    CURRENT_STAGE = "close_seed"
    emit("WIN_STAGE name=close_seed")
    check_backend(ctx1, install_dir, backend_exe)
    close_start = time.monotonic()
    trigger_close(ctx1)
    wait_exit_no_dialog(ctx1, install_dir, close_start, "seed", 20)

    CURRENT_STAGE = "launch2"
    emit("WIN_STAGE name=launch2")
    ctx2 = launch_and_wait(app_exe, install_dir, backend_exe, cell, 2)

    CURRENT_STAGE = "reopen"
    emit("WIN_STAGE name=reopen")
    run_g("reopen", ctx2, cell, case_cjs, node_exe)

    CURRENT_STAGE = "stop_backend"
    emit("WIN_STAGE name=stop_backend")
    stop_backend(ctx2, install_dir, backend_exe)

    CURRENT_STAGE = "offline"
    emit("WIN_STAGE name=offline")
    run_g("offline", ctx2, cell, case_cjs, node_exe)

    CURRENT_STAGE = "close_continue"
    emit("WIN_STAGE name=close_continue")
    trigger_close(ctx2)
    handle_confirm_dialog(ctx2, "continue", 60)
    if ctx2["proc"].poll() is not None:
        fail("APP_DIED")

    CURRENT_STAGE = "export"
    emit("WIN_STAGE name=export")
    run_g("export", ctx2, cell, case_cjs, node_exe)

    CURRENT_STAGE = "close_exit"
    emit("WIN_STAGE name=close_exit")
    close_start = time.monotonic()
    trigger_close(ctx2)
    handle_confirm_dialog(ctx2, "exit", 60)
    wait_exit_after_dialog(ctx2, install_dir, close_start, "final", 20)

    if not wait_job_only_self(10, "normal"):
        fail("JOB_LEFTOVER")
    emit("WIN_ALL_OK=1")
    return 0


if __name__ == "__main__":
    try:
        exit_code = main()
    except Failure as failure:
        emit(f"WIN_FAIL stage={CURRENT_STAGE} code={sanitize_code(str(failure))}")
        if not cleanup_failure():
            emit(f"WIN_CLEANUP_FAIL stage={CURRENT_STAGE} code=CLEANUP")
        sys.exit(1)
    except Exception:
        emit(f"WIN_FAIL stage={CURRENT_STAGE} code=EXC")
        if not cleanup_failure():
            emit(f"WIN_CLEANUP_FAIL stage={CURRENT_STAGE} code=CLEANUP")
        sys.exit(1)
    sys.exit(exit_code)