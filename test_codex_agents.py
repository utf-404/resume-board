import base64
from collections import Counter
from concurrent.futures import Future, ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import socket
import struct
import subprocess
from threading import Event, Thread
import unittest
from unittest.mock import Mock, patch

from codex_agents import _agent, _Connection, _list_agents, _RpcError, observe_agents


class AgentObserverTests(unittest.TestCase):
    def test_scoped_root_and_descendant_queries_return_only_display_fields(self):
        path = str(Path.cwd())
        root = dict(id='main', cwd=path, status={'type': 'active'}, updatedAt=123,
                    preview='private conversation', turns=['private response'])
        child = dict(root, id='child', agentNickname='Curie',
                     source={'subAgent': {'thread_spawn': {'parent_thread_id': 'main',
                                                           'agent_path': '/root/inspector'}}},
                     status={'type': 'active', 'activeFlags': ['waitingOnUserInput']})
        grandchild = dict(root, id='grandchild', parentThreadId='child', agentRole='reviewer',
                          status={'type': 'notLoaded'})
        calls = Counter()

        def reply(method, params):
            if method == 'initialize':
                self.assertTrue(params['capabilities']['experimentalApi'])
                return {}
            self.assertEqual(method, 'thread/list')
            self.assertEqual(params['cwd'], path)
            self.assertIn('subAgentThreadSpawn', params['sourceKinds'])
            self.assertTrue(params['currentAccountOnly'])
            self.assertTrue(params['useStateDbOnly'])
            ancestor, cursor = params.get('ancestorThreadId'), params.get('cursor')
            calls[ancestor, cursor] += 1
            if ancestor is None:
                return {'data': [root, dict(root, id='other', cwd='/other')]}
            self.assertEqual(ancestor, 'main')
            if cursor is None:
                return {'data': [child], 'nextCursor': 'page2'}
            return {'data': [grandchild, child]}

        connection = Mock()
        connection.call.side_effect = reply
        result = _list_agents(connection, path)
        self.assertTrue(result['available'])
        self.assertFalse(result['truncated'])
        self.assertIsNone(result['diagnostic'])
        self.assertTrue(result['observed_at'].endswith('+00:00'))
        self.assertEqual(calls, Counter({(None, None): 1, ('main', None): 1, ('main', 'page2'): 1}))
        agents = result['agents']
        self.assertEqual([a['parent_id'] for a in agents], [None, 'main', 'child'])
        self.assertEqual([a['status'] for a in agents], ['active', 'waitingOnUserInput', 'notLoaded'])
        self.assertEqual(agents[1], dict(id='child', parent_id='main', role='inspector',
                                        nickname='Curie', updated_at='1970-01-01T00:02:03+00:00',
                                        status='waitingOnUserInput', cwd=path))
        self.assertNotIn('private', json.dumps(result))

    def test_visible_waiting_root_gets_ancestor_query_before_historical_roots(self):
        path = str(Path.cwd())
        roots = [dict(id=str(i), cwd=path, status={'type': 'notLoaded'}) for i in range(14)]
        roots.append(dict(id='live', cwd=path,
                          status={'type': 'active', 'activeFlags': ['waitingOnApproval']}))
        queries = []

        def reply(method, params):
            if method == 'initialize':
                return {}
            ancestor = params.get('ancestorThreadId')
            queries.append(ancestor)
            if ancestor is None:
                return {'data': roots}
            if ancestor == 'live':
                return {'data': [dict(id='worker', cwd=path, parentThreadId='live')]}
            return {'data': []}

        connection = Mock()
        connection.call.side_effect = reply
        result = _list_agents(connection, path)
        self.assertEqual(queries[:2], [None, 'live'])
        self.assertEqual(len(queries), 12)
        self.assertTrue(result['truncated'])
        self.assertIsNone(result['diagnostic'])
        self.assertIn('worker', [agent['id'] for agent in result['agents']])

    def test_ancestry_failure_keeps_root_metadata_and_explains_partial_data(self):
        path = str(Path.cwd())
        root = dict(id='main', cwd=path)
        # Old implementations can reject the argument or silently ignore it.
        for last_response in (_RpcError(-32602), {'data': [root]}):
            with self.subTest(last_response=last_response):
                connection = Mock()
                connection.call.side_effect = [{}, {'data': [root]}, last_response]
                result = _list_agents(connection, path)
                self.assertTrue(result['available'])
                self.assertTrue(result['truncated'])
                self.assertEqual([a['id'] for a in result['agents']], ['main'])
                self.assertEqual(result['diagnostic'], 'ancestry_unsupported')

    def test_worktrees_are_deduplicated_and_exactly_allowlisted(self):
        root = '/tmp/프로젝트'
        linked = '/tmp/다른 가지'
        other = '/tmp/프로젝트-별도'
        primary = dict(id='main', cwd=root)
        child = dict(id='child', cwd=linked, parentThreadId='main')
        connection = Mock()
        connection.call.side_effect = [
            {}, {'data': [primary]},
            {'data': [child, dict(child, id='outside', cwd=other),
                      dict(child, id='folder', cwd=linked + '/nested')]},
        ]
        with patch('codex_agents.MAX_WORKTREE_PATHS', 2):
            result = _list_agents(connection, root, (linked, root, other))
        for query in connection.call.call_args_list[1:]:
            self.assertEqual(query.args[1]['cwd'], [root, linked])
            self.assertTrue(query.args[1]['currentAccountOnly'])
        self.assertTrue(result['truncated'])
        self.assertEqual([(a['id'], a['cwd']) for a in result['agents']],
                         [('main', root), ('child', linked)])

    def test_truncated_lists_and_unknown_states(self):
        with patch('codex_agents.MAX_PAGES', 1):
            conn = Mock()
            conn.call.side_effect = [{}, {'data': [], 'nextCursor': 'more'}]
            self.assertTrue(_list_agents(conn, '/tmp')['truncated'])
        for status, expected in (({}, 'unknown'), ({'type': 'new'}, 'unknown'),
                                 ({'type': 'systemError'}, 'systemError'),
                                 ({'type': 'idle'}, 'idle'),
                                 ({'type': 'active', 'activeFlags': ['waitingOnApproval']}, 'waitingOnApproval')):
            with self.subTest(status=status):
                self.assertEqual(_agent(dict(id='a', status=status))['status'], expected)

    @unittest.skipUnless(hasattr(socket, 'AF_UNIX'), 'Unix-domain sockets unavailable')
    def test_cli_missing_or_daemon_stopped(self):
        with patch('codex_agents.subprocess.run', side_effect=FileNotFoundError('codex')):
            result = observe_agents('.')
            self.assertFalse(result['available'])
            self.assertEqual(result['agents'], [])
            self.assertTrue(result['error'])
            self.assertIsNone(result['observed_at'])
            self.assertEqual(result['diagnostic'], 'cli_missing')
        with patch('codex_agents.subprocess.run', return_value=Mock(stdout=b'{"status":"stopped"}')):
            result = observe_agents('.')
            self.assertFalse(result['available'])
            self.assertEqual(result['diagnostic'], 'daemon_stopped')
        with patch('codex_agents.subprocess.run', side_effect=subprocess.TimeoutExpired('codex', 2)):
            self.assertEqual(observe_agents('.')['diagnostic'], 'timeout')
        daemon = b'{"status":"running","socketPath":"/tmp/test.sock"}'
        with patch('codex_agents.subprocess.run', return_value=Mock(stdout=daemon)):
            with patch('codex_agents.socket.socket', side_effect=OSError):
                self.assertEqual(observe_agents('.')['diagnostic'], 'connection_failed')
        with patch('codex_agents.subprocess.run', return_value=Mock(stdout=b'not json')):
            self.assertEqual(observe_agents('.')['diagnostic'], 'protocol_error')

    def test_socket_handshake_and_fragmented_rpc_response(self):
        client, peer = socket.socketpair()
        self.addCleanup(client.close)
        self.addCleanup(peer.close)
        client.settimeout(1)
        peer.settimeout(1)
        def fake_server():
            handshake = b''
            while b'\r\n\r\n' not in handshake:
                handshake += peer.recv(8192)
            key = next(line.split(b': ', 1)[1] for line in handshake.splitlines()
                       if line.startswith(b'Sec-WebSocket-Key:'))
            accept = base64.b64encode(hashlib.sha1(key + b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest())
            peer.sendall(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n'
                         b'Sec-WebSocket-Accept: ' + accept + b'\r\n\r\n')
            with peer.makefile('rb') as stream:
                _, size = stream.read(2)
                size &= 127
                if size == 126:
                    size = struct.unpack('>H', stream.read(2))[0]
                mask = stream.read(4)
                request = json.loads(bytes(x ^ mask[i % 4] for i, x in enumerate(stream.read(size))))
                message = json.dumps({'id': request['id'], 'result': {'data': []}}).encode()
                # A ping can be interleaved with a fragmented text message.
                peer.sendall(b'\x01\x02' + message[:2] + b'\x89\x01x'
                             + bytes([128, len(message) - 2]) + message[2:])

        server = Thread(target=fake_server, daemon=True)
        server.start()
        conn = _Connection(client)
        conn.handshake()
        result = conn.call('thread/list', {'cwd': '/' + 'x' * 220})
        server.join(2)
        self.assertFalse(server.is_alive())
        self.assertEqual(result, {'data': []})

    @unittest.skipUnless(hasattr(socket, 'AF_UNIX'), 'Unix-domain sockets unavailable')
    def test_concurrent_observers_share_only_daemon_discovery_in_flight(self):
        started = Event()
        joined = Event()
        release = Event()

        class DiscoveryFuture(Future):
            def result(self):
                joined.set()
                return super().result()

        def discover(*args, **kwargs):
            started.set()
            if not release.wait(3):
                raise TimeoutError()
            return Mock(stdout=b'{"status":"stopped"}')

        with patch('codex_agents.Future', DiscoveryFuture):
            with patch('codex_agents.subprocess.run', side_effect=discover) as run:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    first = pool.submit(observe_agents, '.')
                    try:
                        self.assertTrue(started.wait(2))
                        second = pool.submit(observe_agents, '.')
                        self.assertTrue(joined.wait(2))
                    finally:
                        release.set()
                    self.assertEqual(first.result()['diagnostic'], 'daemon_stopped')
                    self.assertEqual(second.result()['diagnostic'], 'daemon_stopped')
                    self.assertEqual(run.call_count, 1)
                    # Completed discovery is never cached for later polls.
                    self.assertEqual(observe_agents('.')['diagnostic'], 'daemon_stopped')
                    self.assertEqual(run.call_count, 2)
