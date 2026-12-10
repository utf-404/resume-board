"""Read project-scoped Codex sessions through the user's OpenSSH client."""
import os
import posixpath
import re
import subprocess
from threading import Event, Thread, Timer
from time import monotonic

from codex_agents import _Connection, _list_agents, _snapshot, _with_activities


MESSAGES = {
    'ssh_missing': '이 컴퓨터에 OpenSSH 클라이언트를 설치해 주세요.',
    'ssh_auth': 'SSH 인증에 실패했습니다. 터미널에서 같은 별칭의 키 인증을 확인해 주세요.',
    'ssh_host_key': 'SSH 호스트 키를 확인할 수 없습니다. 터미널에서 서버 지문을 확인해 주세요.',
    'remote_cli_missing': '원격에서 Codex를 찾을 수 없습니다. 설치 상태와 SSH 명령의 PATH를 확인해 주세요.',
    'remote_daemon_stopped': '원격 Codex 앱 서버에 연결할 수 없습니다. 원격 계정의 데몬 상태를 확인해 주세요.',
    'remote_protocol': '원격 Codex의 프록시와 세션 조회 기능을 확인해 주세요.',
    'ssh_timeout': '원격 응답 시간이 초과됐습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.',
    'ssh_failed': 'SSH 연결에 실패했습니다. 호스트 별칭과 네트워크 연결을 확인해 주세요.',
}


def validate_remote(host, path):
    if not isinstance(host, str) or not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9._-]{0,252}', host):
        raise ValueError('SSH 설정에 등록한 호스트 별칭을 입력해 주세요.')
    if (not isinstance(path, str) or not path.startswith('/') or len(path) > 4096
            or '..' in path.split('/') or not path.isprintable()):
        raise ValueError('원격 Linux 프로젝트의 절대 경로를 입력해 주세요.')
    return host, posixpath.normpath('/' + path.lstrip('/'))


def _diagnostic(code, message):
    message = message.lower()
    if 'host key verification failed' in message or 'host identification has changed' in message:
        return 'ssh_host_key'
    if code == 255 and ('permission denied' in message or 'authentication failed' in message):
        return 'ssh_auth'
    if code == 127 or ('codex' in message and 'command not found' in message):
        return 'remote_cli_missing'
    if 'failed to connect to socket' in message or 'app-server-control.sock' in message:
        return 'remote_daemon_stopped'
    if code == 255:
        return 'ssh_failed'
    return 'remote_protocol'


class _ProxyStream:
    def __init__(self, process):
        self.process = process

    def settimeout(self, seconds):
        # The process-wide deadline also interrupts blocked writes on Windows.
        pass

    def recv(self, size):
        return os.read(self.process.stdout.fileno(), size)

    def sendall(self, data):
        pending = memoryview(data)
        while pending:
            written = os.write(self.process.stdin.fileno(), pending)
            pending = pending[written:]


def observe_remote(host, path):
    host, path = validate_remote(host, path)
    command = ['ssh', '-T', '-a', '-x', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
               '-o', 'ConnectTimeout=5', '-o', 'ClearAllForwardings=yes', '-o', 'ControlPath=none',
               '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none',
               host, 'codex', 'app-server', 'proxy']
    try:
        process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, bufsize=0,
                                   creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    except FileNotFoundError:
        diagnostic = 'ssh_missing'
    except OSError:
        diagnostic = 'ssh_failed'
    else:
        with process:
            errors = bytearray()
            expired = Event()

            def drain_errors():
                while chunk := process.stderr.read(8192):
                    errors.extend(chunk)
                    del errors[:-8192]

            def expire():
                expired.set()
                process.kill()

            reader = Thread(target=drain_errors, daemon=True)
            reader.start()
            timer = Timer(12, expire)
            timer.start()
            try:
                connection = _Connection(_ProxyStream(process))
                connection.deadline = monotonic() + 12
                connection.handshake()
                snapshot = _list_agents(connection, path)
                return _with_activities(connection, snapshot, remote=True)
            except (TimeoutError, ConnectionError, OSError, ValueError, RuntimeError):
                process.stdin.close()
                try:
                    process.wait(timeout=0.5)
                except subprocess.TimeoutExpired:
                    process.kill()
                process.wait()
                reader.join(timeout=1)
                diagnostic = ('ssh_timeout' if expired.is_set() else
                              _diagnostic(process.returncode, errors.decode('utf-8', 'replace')))
            finally:
                timer.cancel()
                timer.join()
                if process.poll() is None:
                    process.kill()
                process.wait()
                reader.join(timeout=1)
    snapshot = _snapshot((), available=False, diagnostic=diagnostic)
    snapshot['error'] = MESSAGES[diagnostic]
    return snapshot
