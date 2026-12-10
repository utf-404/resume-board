"""Read project-scoped thread metadata from an already running local Codex daemon."""
import base64
from collections import deque
from concurrent.futures import Future
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import posixpath
import socket
import struct
import subprocess
from threading import Lock
from time import monotonic


SOURCE_KINDS = ['cli', 'vscode', 'exec', 'appServer', 'subAgent', 'subAgentReview',
                'subAgentCompact', 'subAgentThreadSpawn', 'subAgentOther', 'unknown']
PAGE_SIZE = 50
MAX_PAGES = 12
MAX_AGENTS = 200
MAX_ACTIVITY_AGENTS = 8
ACTIVITY_PAGE_SIZE = 6
MAX_WORKTREE_PATHS = 32
MAX_MESSAGE = 4 * 1024 * 1024
ACTIVE_STATUSES = {'active', 'waitingOnApproval', 'waitingOnUserInput'}
DIAGNOSTICS = {
    'cli_missing': 'Codex 실행 파일을 찾을 수 없습니다.',
    'daemon_stopped': '로컬 Codex 서버가 실행 중이 아닙니다.',
    'socket_unsupported': '로컬 Codex 서버 소켓을 사용할 수 없습니다.',
    'timeout': 'Codex 서버 응답 시간이 초과됐습니다.',
    'connection_failed': '실행 중인 로컬 Codex 서버에 연결할 수 없습니다.',
    'protocol_error': 'Codex 서버 응답을 처리할 수 없습니다.',
    'ancestry_unsupported': '현재 Codex 서버에서 하위 세션을 조회할 수 없습니다.',
}
_discovery_lock = Lock()
_discovery_future = None


class _RpcError(ValueError):
    def __init__(self, code):
        self.code = code


class _Connection:
    """JSON-RPC over the daemon's local RFC 6455 control socket."""
    def __init__(self, sock):
        self.sock = sock
        self.deadline = monotonic() + 4
        self.buffer = bytearray()
        self.request_id = 0

    def _receive(self):
        remaining = self.deadline - monotonic()
        if remaining <= 0:
            raise TimeoutError
        self.sock.settimeout(remaining)
        chunk = self.sock.recv(65536)
        if not chunk:
            raise ConnectionError
        self.buffer.extend(chunk)

    def _read(self, count):
        while len(self.buffer) < count:
            self._receive()
        value = self.buffer[:count]
        del self.buffer[:count]
        return value

    def handshake(self):
        key = base64.b64encode(os.urandom(16))
        self.sock.sendall(b'GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n'
                          b'Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\n'
                          b'Sec-WebSocket-Key: ' + key + b'\r\n\r\n')
        while b'\r\n\r\n' not in self.buffer:
            self._receive()
            if len(self.buffer) > 8192:
                raise ValueError('Invalid handshake')
        header = self._read(self.buffer.index(b'\r\n\r\n') + 4)
        status, *fields = bytes(header).split(b'\r\n')
        headers = {name.lower(): value.strip() for line in fields if b':' in line
                   for name, value in [line.split(b':', 1)]}
        magic = b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
        expected = base64.b64encode(hashlib.sha1(key + magic).digest())
        if (status.split()[1:2] != [b'101'] or headers.get(b'sec-websocket-accept') != expected
                or headers.get(b'upgrade', b'').lower() != b'websocket'):
            raise ValueError('Invalid handshake')

    def _send(self, opcode, payload):
        length = len(payload)
        if length < 126:
            size = bytes([128 | length])
        elif length <= 65535:
            size = b'\xfe' + struct.pack('>H', length)
        elif length <= MAX_MESSAGE:
            size = b'\xff' + struct.pack('>Q', length)
        else:
            raise ValueError('RPC request too large')
        mask = os.urandom(4)
        body = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))
        self.sock.sendall(bytes([128 | opcode]) + size + mask + body)

    def _message(self):
        message = bytearray()
        fragmented = False
        while True:
            flags, size = self._read(2)
            opcode = flags & 15
            final = bool(flags & 128)
            if flags & 112 or size & 128:
                raise ValueError('Unsupported frame')
            if opcode >= 8 and (not final or size > 125):
                raise ValueError('Invalid control frame')
            if size == 126:
                size = struct.unpack('>H', self._read(2))[0]
            elif size == 127:
                size = struct.unpack('>Q', self._read(8))[0]
            if opcode == 8:
                raise ConnectionError
            if opcode in (9, 10):
                payload = self._read(size)
                if opcode == 9:
                    self._send(10, payload)
                continue
            if opcode != (0 if fragmented else 1) or len(message) + size > MAX_MESSAGE:
                raise ValueError('Unsupported message')
            message.extend(self._read(size))
            if final:
                return json.loads(message)
            fragmented = True

    def notify(self, method):
        self._send(1, json.dumps({'jsonrpc': '2.0', 'method': method}).encode())

    def call(self, method, params):
        self.request_id += 1
        self._send(1, json.dumps(dict(jsonrpc='2.0', id=self.request_id, method=method,
                                      params=params)).encode())
        while True:
            reply = self._message()
            if not isinstance(reply, dict):
                raise ValueError('Invalid RPC message')
            if reply.get('id') == self.request_id:
                error = reply.get('error')
                if isinstance(error, dict):
                    raise _RpcError(error.get('code'))
                result = reply.get('result')
                if not isinstance(result, dict):
                    raise ValueError('Codex RPC failed')
                return result


def _agent(row):
    status = row.get('status') or {}
    kind = status.get('type') if isinstance(status, dict) else None
    if kind == 'active':
        flags = status.get('activeFlags')
        if isinstance(flags, list):
            for wait in ('waitingOnApproval', 'waitingOnUserInput'):
                if wait in flags:
                    kind = wait
                    break
    elif kind not in ('idle', 'systemError', 'notLoaded'):
        kind = 'unknown'
    try:
        updated_at = datetime.fromtimestamp(row['updatedAt'], timezone.utc).isoformat()
    except (KeyError, TypeError, ValueError, OverflowError, OSError):
        updated_at = None
    source = row.get('source')
    subagent = source.get('subAgent') if isinstance(source, dict) else None
    spawn = subagent.get('thread_spawn') if isinstance(subagent, dict) else None
    spawn = spawn if isinstance(spawn, dict) else {}
    parent_id = row.get('parentThreadId') or spawn.get('parent_thread_id')
    role = row.get('agentRole') or spawn.get('agent_role')
    agent_path = spawn.get('agent_path')
    if not role and isinstance(agent_path, str):
        role = agent_path.rstrip('/').rsplit('/', 1)[-1]
    nickname = row.get('agentNickname') or spawn.get('agent_nickname')
    agent = dict(id=row['id'], parent_id=parent_id if isinstance(parent_id, str) else None,
                 role=role if isinstance(role, str) else None,
                 nickname=nickname if isinstance(nickname, str) else None,
                 status=kind, updated_at=updated_at, cwd=row.get('cwd'))
    name = row.get('name')
    if isinstance(name, str):
        title = ' '.join(''.join(c if c.isprintable() else ' ' for c in name).split())
        if title:
            agent['title'] = title if len(title) <= 120 else title[:119].rstrip() + '…'
    return agent


def _snapshot(agents, *, available=True, truncated=False, diagnostic=None):
    return dict(available=available, agents=list(agents), truncated=truncated,
                observed_at=datetime.now(timezone.utc).isoformat() if available else None,
                diagnostic=diagnostic, error=DIAGNOSTICS.get(diagnostic))


_ITEM_ACTIONS = {
    'commandExecution': ('command', '터미널 명령 실행'),
    'fileChange': ('edit', '파일 변경'),
    'webSearch': ('search', '웹 검색'),
    'mcpToolCall': ('tool', 'MCP 도구 호출'),
    'dynamicToolCall': ('tool', '도구 호출'),
    'collabAgentToolCall': ('delegate', '에이전트 협업'),
    'subAgentActivity': ('delegate', '하위 에이전트 활동'),
    'plan': ('plan', '작업 계획 작성'),
    'agentMessage': ('response', '응답 작성'),
    'enteredReviewMode': ('review', '검토 시작'),
    'exitedReviewMode': ('review', '검토 종료'),
    'imageView': ('image', '이미지 확인'),
    'imageGeneration': ('image', '이미지 생성'),
}

_COLLAB_ACTIONS = {
    'spawnAgent': '하위 에이전트 시작', 'sendInput': '에이전트에 작업 전달',
    'followupTask': '후속 작업 배정', 'sendMessage': '에이전트에 메시지 전달',
    'wait': '에이전트 결과 대기', 'listAgents': '에이전트 목록 조회',
    'resumeAgent': '에이전트 재개', 'interruptAgent': '에이전트 중단', 'closeAgent': '에이전트 종료',
}


def _item_activity(item, cwd, running, *, remote=False):
    kind = item.get('type')
    if not isinstance(kind, str) or kind not in _ITEM_ACTIONS:
        return None
    category, label = _ITEM_ACTIONS[kind]
    filename = None
    if kind == 'commandExecution':
        actions = item.get('commandActions')
        if isinstance(actions, list) and len(actions) == 1 and isinstance(actions[0], dict):
            action = actions[0]
            if action.get('type') == 'read':
                label = '파일 읽기'
                # Relative command paths refer to the command cwd, which may differ
                # from the project root. Only display unambiguous basenames.
                filename = action.get('path')
                path_ops = posixpath if remote else os.path
                if isinstance(filename, str) and not path_ops.isabs(filename) and item.get('cwd') != cwd:
                    filename = None
            elif action.get('type') == 'search':
                category, label = 'search', '코드 검색'
            elif action.get('type') == 'listFiles':
                label = '파일 목록 조회'
    elif kind == 'fileChange':
        changes = item.get('changes')
        if isinstance(changes, list) and changes:
            if len(changes) == 1 and isinstance(changes[0], dict):
                filename = changes[0].get('path')
            elif len(changes) > 1:
                label = f'파일 {len(changes)}개 변경'
    elif kind == 'collabAgentToolCall' and isinstance(item.get('tool'), str):
        label = _COLLAB_ACTIONS.get(item['tool'], label)
    elif kind == 'subAgentActivity':
        event = item.get('kind')
        if isinstance(event, str):
            label = {'started': '하위 에이전트 시작', 'interacted': '하위 에이전트와 통신',
                     'completed': '하위 에이전트 완료', 'interrupted': '하위 에이전트 중단'}.get(event, label)
    if isinstance(filename, str) and filename and len(filename) <= 4096:
        if remote:
            target = PurePosixPath(posixpath.normpath(posixpath.join(cwd, filename)))
        else:
            target = Path(os.path.normpath(Path(cwd) / filename))
        if (target.is_relative_to(cwd) and len(target.name) <= 80 and target.name
                and all(c.isalnum() or c in ' ._-' for c in target.name)):
            label += f' · {target.name}'
    return dict(kind=category, label=label, current=running and item.get('status') == 'inProgress')


def _latest_activity(connection, agent, *, remote=False):
    turns = connection.call('thread/turns/list', dict(threadId=agent['id'], limit=1,
                            sortDirection='desc', itemsView='notLoaded')).get('data')
    if not isinstance(turns, list) or len(turns) != 1 or not isinstance(turns[0], dict):
        return None
    turn = turns[0]
    turn_id = turn.get('id')
    if not isinstance(turn_id, str) or not turn_id:
        return None
    entries = connection.call('thread/items/list', dict(
        threadId=agent['id'], turnId=turn_id, sortDirection='desc', limit=ACTIVITY_PAGE_SIZE,
        deferOutput=dict(commandExecution=True, mcpToolCall=True))).get('data')
    if not isinstance(entries, list) or len(entries) > ACTIVITY_PAGE_SIZE:
        return None
    running = agent['status'] == 'active' and turn.get('status') == 'inProgress'
    last_action = None
    last_response = None
    for entry in entries:
        if not isinstance(entry, dict) or entry.get('turnId') != turn_id:
            continue
        item = entry.get('item')
        if isinstance(item, dict):
            activity = _item_activity(item, agent['cwd'], running and entry.get('completedAtMs') is None,
                                      remote=remote)
            if not activity:
                continue
            if activity['current']:
                return activity
            # A final chat reply often follows the actual work in the same turn.
            if activity['kind'] == 'response':
                last_response = last_response or activity
            elif last_action is None:
                last_action = activity
    return last_action or last_response


def _with_activities(connection, snapshot, *, remote=False):
    # Only query IDs already returned by the project/account-filtered list.
    agents = sorted(snapshot['agents'], key=lambda a: (a['status'] not in ACTIVE_STATUSES,
                                                      a['status'] == 'notLoaded'))
    for agent in agents[:MAX_ACTIVITY_AGENTS]:
        if monotonic() >= connection.deadline:
            break
        try:
            activity = _latest_activity(connection, agent, remote=remote)
        except _RpcError as exc:
            if exc.code == -32601:
                break
            continue  # This thread's history store may not support pagination.
        except (ValueError, OSError):
            break  # Preserve the completed metadata snapshot if the connection fails.
        if activity:
            agent['activity'] = activity
    return snapshot


def _list_agents(connection, path, paths=()):
    connection.call('initialize', {'clientInfo': {'name': 'resume-board', 'version': '1'},
                                   'capabilities': {'experimentalApi': True}})
    connection.notify('initialized')
    requested = list(dict.fromkeys((path, *paths)))
    allowed = requested[:MAX_WORKTREE_PATHS]
    filters = dict(cwd=allowed[0] if len(allowed) == 1 else allowed,
                   limit=PAGE_SIZE, currentAccountOnly=True, useStateDbOnly=True,
                   sourceKinds=SOURCE_KINDS, sortKey='updated_at')
    agents = {}
    # Plain lists can omit spawned agents. Each ancestor query includes every
    # descendant depth; keep the same project and account filters on every page.
    active_ancestors = deque()
    root_pages = deque([(None, None)])
    other_ancestors = deque()
    queues = (active_ancestors, root_pages, other_ancestors)
    seen_pages = set()
    for _ in range(MAX_PAGES):
        queue = next((q for q in queues if q), None)
        if queue is None:
            break
        ancestor, cursor = queue.popleft()
        params = dict(filters)
        if ancestor:
            params['ancestorThreadId'] = ancestor
        if cursor:
            params['cursor'] = cursor
        try:
            result = connection.call('thread/list', params)
        except _RpcError as exc:
            if ancestor and exc.code in (-32601, -32602):
                return _snapshot(agents.values(), truncated=True, diagnostic='ancestry_unsupported')
            raise
        except TimeoutError:
            if agents:
                return _snapshot(agents.values(), truncated=True, diagnostic='timeout')
            raise
        data = result.get('data')
        if not isinstance(data, list) or len(data) > PAGE_SIZE:
            raise ValueError('Invalid thread list')
        for row in data:
            if (not isinstance(row, dict) or row.get('cwd') not in allowed or
                    not isinstance(row.get('id'), str) or not row['id']):
                continue
            agent = _agent(row)
            # Older servers can ignore an unknown filter and return the root list.
            if ancestor and (not agent['parent_id'] or agent['id'] == ancestor):
                return _snapshot(agents.values(), truncated=True, diagnostic='ancestry_unsupported')
            if agent['id'] in agents:
                continue
            if len(agents) == MAX_AGENTS:
                return _snapshot(agents.values(), truncated=True)
            agents[agent['id']] = agent
            if ancestor is None and not agent['parent_id']:
                ancestors = active_ancestors if agent['status'] in ACTIVE_STATUSES else other_ancestors
                ancestors.append((agent['id'], None))
        cursor = result.get('nextCursor')
        if cursor:
            if not isinstance(cursor, str) or len(cursor) > 2048 or (ancestor, cursor) in seen_pages:
                raise ValueError('Invalid cursor')
            seen_pages.add((ancestor, cursor))
            queue.append((ancestor, cursor))
    return _snapshot(agents.values(), truncated=any(queues) or len(requested) > len(allowed))


def _discover_daemon():
    global _discovery_future
    with _discovery_lock:
        leader = _discovery_future is None
        if leader:
            _discovery_future = Future()
        future = _discovery_future
    if leader:
        # Share only the discovery command while it runs. Account and session
        # queries each retain their own live connection and result.
        try:
            process = subprocess.run(['codex', 'app-server', 'daemon', 'version'],
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                     stdin=subprocess.DEVNULL, timeout=2, check=True)
            future.set_result(process.stdout)
        except BaseException as error:
            future.set_exception(error)
        finally:
            with _discovery_lock:
                _discovery_future = None
    return future.result()


def _connect_windows_unix(sock, address):
    """Connect a Winsock AF_UNIX socket when CPython lacks its address converter."""
    import ctypes
    import errno
    import select

    path = address.encode('utf-8')
    if b'\0' in path or len(path) >= 108:
        raise ValueError('Invalid local socket path')
    sockaddr = struct.pack('=H108s', 1, path)  # Windows SOCKADDR_UN
    winsock = ctypes.WinDLL('Ws2_32')
    connect = winsock.connect
    connect.argtypes = [ctypes.c_size_t, ctypes.c_void_p, ctypes.c_int]
    if connect(sock.fileno(), sockaddr, len(sockaddr)) == 0:
        return
    error = winsock.WSAGetLastError()
    if error == errno.WSAEWOULDBLOCK:
        _, ready, failed = select.select([], [sock], [sock], sock.gettimeout())
        if not ready and not failed:
            raise TimeoutError
        error = sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
    if error:
        raise ctypes.WinError(error)


def observe_agents(path, paths=()):
    family = getattr(socket, 'AF_UNIX', None)
    if family is None and os.name != 'nt':
        return _snapshot((), available=False, diagnostic='socket_unsupported')
    try:
        raw = _discover_daemon()
    except FileNotFoundError:
        return _snapshot((), available=False, diagnostic='cli_missing')
    except subprocess.TimeoutExpired:
        return _snapshot((), available=False, diagnostic='timeout')
    except (OSError, subprocess.CalledProcessError):
        return _snapshot((), available=False, diagnostic='protocol_error')
    try:
        daemon = json.loads(raw)
        if not isinstance(daemon, dict) or not isinstance(daemon.get('status'), str):
            return _snapshot((), available=False, diagnostic='protocol_error')
        if daemon['status'] != 'running':
            return _snapshot((), available=False, diagnostic='daemon_stopped')
        address = daemon.get('socketPath')
        if not isinstance(address, str) or not os.path.isabs(address):
            return _snapshot((), available=False, diagnostic='socket_unsupported')
        with socket.socket(family or 1, socket.SOCK_STREAM) as sock:
            sock.settimeout(2)
            if family is None:
                _connect_windows_unix(sock, address)
            else:
                sock.connect(address)
            connection = _Connection(sock)
            connection.handshake()
            snapshot = _list_agents(connection, str(Path(path).resolve()),
                                    tuple(str(Path(p).resolve()) for p in paths))
            return _with_activities(connection, snapshot)
    except TimeoutError:
        return _snapshot((), available=False, diagnostic='timeout')
    except OSError:
        return _snapshot((), available=False, diagnostic='connection_failed')
    except (ValueError, RuntimeError):
        return _snapshot((), available=False, diagnostic='protocol_error')
