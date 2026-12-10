"""Run with python -m unittest discover -s tests."""
from http.client import HTTPConnection
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from project_store import ProjectStore
from server import create_server
from ssh_observer import observe_remote


class RemoteTests(unittest.TestCase):
    def test_invalid_inputs_never_launch_ssh(self):
        with patch('ssh_observer.subprocess.Popen') as launch:
            for host, path in [('-option', '/repo'), ('user@host', '/repo'),
                               ('dev', '../repo'), ('dev', '/repo/../other'),
                               ('dev', '/repo\nother')]:
                with self.subTest(host=host, path=path), self.assertRaises(ValueError):
                    observe_remote(host, path)
            launch.assert_not_called()

    def test_remote_path_is_rpc_data_only(self):
        path = "/srv/한글 folder; echo hi"
        with patch('ssh_observer.subprocess.Popen', side_effect=FileNotFoundError) as launch:
            result = observe_remote('dev', path)
        args = launch.call_args.args[0]
        self.assertNotIn(path, args)
        self.assertEqual(args[args.index('dev') + 1:], ['codex', 'app-server', 'proxy'])
        self.assertIn('StrictHostKeyChecking=yes', args)
        self.assertFalse(result['available'])
        self.assertEqual(result['diagnostic'], 'ssh_missing')

    def test_only_verified_connection_is_persisted(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        directory = Path(temporary.name)
        file = directory / 'projects.json'
        store = ProjectStore(file, initial=None)
        entry, _ = store.add(str(directory))
        api = create_server(port=0, store=store)
        thread = Thread(target=api.serve_forever, kwargs={'poll_interval': 0.02})
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(api.server_close)
        self.addCleanup(api.shutdown)

        def request(method, route, data=None):
            client = HTTPConnection('127.0.0.1', api.server_port, timeout=4)
            try:
                client.request(method, f"/api/projects/{entry['id']}{route}",
                               json.dumps(data) if data is not None else None,
                               {'Content-Type': 'application/json'})
                response = client.getresponse()
                return response.status, json.load(response)
            finally:
                client.close()

        first = {'host': 'dev', 'path': '/srv/repo'}
        online = {'available': True, 'agents': []}
        offline = {'available': False, 'error': 'SSH 인증 실패', 'diagnostic': 'ssh_auth'}
        with patch('server.observe_remote', side_effect=[online, offline, online]) as observe:
            self.assertEqual(request('GET', '/remote-agents')[0], 404)
            status, saved = request('POST', '/ssh', dict(first, path='/srv//repo/'))
            self.assertEqual(status, 200)
            self.assertEqual(saved['ssh'], first)
            self.assertEqual(request('POST', '/ssh', dict(first, host='other'))[0], 502)
            self.assertEqual(ProjectStore(file, initial=None).list()[0]['ssh'], first)
            status, snapshot = request('GET', '/remote-agents')
            self.assertEqual(status, 200)
            self.assertTrue(snapshot['available'])
            observe.assert_called_with('dev', '/srv/repo')
            self.assertEqual(request('DELETE', '/ssh')[0], 200)
            self.assertEqual(request('GET', '/remote-agents')[0], 404)
