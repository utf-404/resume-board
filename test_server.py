import http.client
import json
from datetime import datetime, timezone
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch

from server import ProjectStore, create_server, git_snapshot, parse_handoff, project_snapshot


class BackendTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.project = self.root / '한글 project'
        self.project.mkdir()
        self.store = ProjectStore(self.root / 'state/projects.json', initial=None)
        self.static = self.root / 'static'
        self.static.mkdir()
        (self.static / 'index.html').write_text('hello')
        self.server = create_server(port=0, store=self.store, static_dir=self.static)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temporary.cleanup()

    def request(self, method, url, data=None, headers=None):
        client = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=4)
        body = json.dumps(data).encode() if data is not None else None
        client.request(method, url, body, headers or {'Content-Type': 'application/json'})
        response = client.getresponse()
        status, raw = response.status, response.read()
        client.close()
        return status, raw

    def test_parser_preserves_multiline_commands_and_code_headings(self):
        text = '# 인계\n## 목표와 완료 조건\n- 로컬 실행\n## 완료한 작업\n- [x] 서버\n## 남은 작업 순서\n1. 화면 확인\n## 다음 실행 명령\n```bash\ncd "한글 project"\n# comment\npython3 server.py\n```\n## 막힌 사항\n- 없음\n'
        sections = parse_handoff(text)
        self.assertEqual(sections['goal'], ['로컬 실행'])
        self.assertEqual(sections['completed'], ['서버'])
        self.assertEqual(sections['remaining'], ['화면 확인'])
        self.assertEqual(sections['commands'], ['cd "한글 project"\n# comment\npython3 server.py'])
        self.assertEqual(sections['blocked'], [])

    def test_standard_agents_handoff_sections_stay_distinct(self):
        text = """# 인계
## 작업 목표와 완료 조건
- 결과 확인
## 완료한 작업과 변경 파일
- 구현 완료
## 주요 결정과 이유
- 원본 보존
## 실행한 검증과 결과
- 단위 검사 통과
## 진행 중인 부분
- 통합 확인 중
## 남은 작업 순서
- [x] 이전 작업
- [ ] 남은 작업
### 세부 단계
1. 화면 확인
## 다음 실행 명령
```bash
cd /tmp
python3 server.py
```
## 막힌 사항
- 없음
"""
        result = parse_handoff(text)
        self.assertEqual(result['in_progress'], ['통합 확인 중'])
        self.assertEqual(result['remaining'], ['남은 작업', '화면 확인'])
        self.assertEqual(result['completed'], ['구현 완료', '이전 작업'])
        self.assertEqual(result['decisions'], ['원본 보존'])
        self.assertEqual(result['validation'], ['단위 검사 통과'])
        self.assertEqual(result['commands'], ['cd /tmp\npython3 server.py'])

    def test_latest_goal_excludes_historical_tasks_and_commands(self):
        text = """# 누적 인계
## 목표와 완료 조건
- 과거 목표
## 남은 순서
- 과거 작업
## 다음 명령
```bash
old-command
```
## 새 목표: Atype
- 목표/완료 조건: 새 제품 검증
- 완료: 새 제품 복사
- 남은 순서/다음 명령: 최초 시험
### 중간 진단
- 다음시험: 이미 끝난 시험
### 최신 진행 기록
- 새 제품 시험 중. 성공은 미확정.
- 다음: 결과 확인
"""
        result = parse_handoff(text)
        self.assertEqual(result['goal'], ['새 제품 검증'])
        self.assertEqual(result['completed'], ['새 제품 복사'])
        self.assertEqual(result['remaining'], ['결과 확인'])
        self.assertEqual(result['commands'], [])
        self.assertEqual(result['in_progress'], ['새 제품 시험 중. 성공은 미확정.'])

    def test_task_details_do_not_erase_commands_or_remaining(self):
        for heading in ('#### 세부 단계', '### 세부 단계'):
            with self.subTest(heading=heading):
                text = """## 새 목표: 기능 개발
### 다음 실행 명령
```bash
python3 app.py
```
### 남은 작업 순서
- 기능 구현
""" + heading + "\n- API 확인\n"
                result = parse_handoff(text)
                self.assertEqual(result['commands'], ['python3 app.py'])
                self.assertEqual(result['remaining'], ['기능 구현', 'API 확인'] if heading.startswith('####') else ['기능 구현'])
                self.assertEqual(result['in_progress'], [])

    def test_colon_goal_statements_are_preserved(self):
        goals = ['처리량: 분당 90개 달성', '제품 크기: 130mm 유지', 'API: v2 구현']
        result = parse_handoff('## 목표와 완료 조건\n' + '\n'.join('- ' + x for x in goals))
        self.assertEqual(result['goal'], goals)

    def test_reference_heading_preserves_current_tasks_and_commands(self):
        text = """## 새 목표
- 설치 확인
### 남은 작업
- [ ] 브라우저 열기
### 다음 실행 명령
`./start.sh`
### 관련 링크
- 설정 안내
## 남은 작업
### 세부 단계
- 화면 확인
"""
        result = parse_handoff(text)
        self.assertEqual(result['remaining'], ['브라우저 열기', '화면 확인'])
        self.assertEqual(result['commands'], ['./start.sh'])
        self.assertEqual(result['in_progress'], [])
        self.assertEqual(result['goal'], ['설치 확인'])

    def test_labeled_checklist_items_follow_their_section(self):
        text = """## 남은 작업
- [ ] 검증: 브라우저 동작 확인
- [ ] 명령: 테스트 환경에 맞게 수정
- [x] 검증: 서버 실행 확인
"""
        result = parse_handoff(text)
        self.assertEqual(result['remaining'], ['검증: 브라우저 동작 확인', '명령: 테스트 환경에 맞게 수정'])
        self.assertEqual(result['completed'], ['검증: 서버 실행 확인'])
        self.assertEqual(result['validation'], [])
        self.assertEqual(result['commands'], [])

    def test_command_prose_and_no_work_are_not_action_items(self):
        text = """## 남은 작업 순서
- 요청 범위의 잔여 작업 없음.
- 필수 구현 잔여 없음.
- 없음
## 막힌 사항
- 없음.
## 다음 실행 명령
저장소 폴더에서:
Python: python3
```bash
cd "my project"
# keep command comments and indentation
python3 app.py
```
또는 다음 명령을 사용하세요.
`./start.sh --port 8766`
"""
        result = parse_handoff(text)
        self.assertEqual(result['remaining'], [])
        self.assertEqual(result['blocked'], [])
        self.assertEqual(result['commands'], ['cd "my project"\n# keep command comments and indentation\npython3 app.py', './start.sh --port 8766'])
        self.assertEqual(parse_handoff('## 남은 작업\n- 차단 사항 없음 확인 테스트 작성')['remaining'], ['차단 사항 없음 확인 테스트 작성'])

    def test_registration_persistence_delete_and_missing_folder(self):
        status, raw = self.request('POST', '/api/projects', {'path': str(self.project)})
        self.assertEqual(status, 201)
        project = json.loads(raw)['project']
        self.assertFalse(project['handoff_exists'])
        self.assertEqual(ProjectStore(self.store.file).list(), self.store.list())
        self.assertEqual(self.request('POST', '/api/projects', {'path': str(self.project)})[0], 200)
        self.project.rmdir()
        response = json.loads(self.request('GET', '/api/projects')[1])
        self.assertIsNotNone(response['projects'][0]['error'])
        self.assertEqual(self.request('DELETE', '/api/projects/' + project['id'])[0], 200)
        self.assertEqual(self.store.list(), [])
        self.assertEqual(self.request('DELETE', '/api/projects/' + project['id'])[0], 404)

    def test_summary_lists_metadata_without_reading_handoff_or_git(self):
        entry, _ = self.store.add(str(self.project))
        handoff = self.project / 'HANDOFF.md'
        handoff.write_text('## 남은 작업\n- 화면 확인', encoding='utf-8')
        missing = self.root / '이동한 폴더'
        missing.mkdir()
        missing_entry, _ = self.store.add(str(missing))
        missing.rmdir()
        read_text = Path.read_text

        def read_registry_only(path, *args, **kwargs):
            self.assertEqual(path, self.store.file)
            return read_text(path, *args, **kwargs)

        with patch.object(Path, 'read_text', read_registry_only), patch('server.git_snapshot') as git:
            status, raw = self.request('GET', '/api/projects?view=summary')
            git.assert_not_called()
        modified = datetime.fromtimestamp(handoff.stat().st_mtime, timezone.utc).isoformat()
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)['projects'], [
            dict(entry, name=self.project.name, updated_at=modified),
            dict(missing_entry, name=missing.name, updated_at=None),
        ])

    def test_detail_reads_only_selected_registered_project(self):
        entry, _ = self.store.add(str(self.project))
        self.store.add(str(self.static))
        (self.project / 'HANDOFF.md').write_text('## 남은 작업\n- 화면 확인', encoding='utf-8')
        url = '/api/projects/' + entry['id']
        with patch('server.project_snapshot', wraps=project_snapshot) as snapshot:
            status, raw = self.request('GET', url)
            snapshot.assert_called_once_with(entry)
        self.assertEqual(status, 200)
        project = json.loads(raw)['project']
        self.assertEqual(project['sections']['remaining'], ['화면 확인'])
        self.assertEqual(project, json.loads(self.request('GET', '/api/projects')[1])['projects'][0])
        self.store.remove(entry['id'])
        self.assertEqual(self.request('GET', url)[0], 404)

    def test_agents_only_observed_on_registered_projects_agent_route(self):
        entry, _ = self.store.add(str(self.project))
        url = '/api/projects/' + entry['id']
        observed = {'available': True, 'agents': [], 'truncated': False, 'error': None}
        with patch('server.observe_agents', return_value=observed) as observer:
            self.assertEqual(self.request('GET', '/api/projects?view=summary')[0], 200)
            self.assertEqual(self.request('GET', url)[0], 200)
            observer.assert_not_called()
            status, raw = self.request('GET', url + '/agents')
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(raw), observed)
            observer.assert_called_once_with(entry['path'])
            self.store.remove(entry['id'])
            self.assertEqual(self.request('GET', url + '/agents')[0], 404)
            observer.assert_called_once()

    def test_agent_worktree_scope_only_passes_linked_paths(self):
        entry, _ = self.store.add(str(self.project))
        project_url = '/api/projects/' + entry['id']
        linked = {'id': '0123456789abcdef', 'path': str(self.root / 'linked'), 'branch': 'feature'}
        result = {'available': True, 'agents': []}
        with (patch('server.get_worktrees', return_value=[linked]) as discovery,
              patch('server.observe_agents', return_value=result) as observer):
            status, raw = self.request('GET', project_url + '/worktrees')
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(raw), {'worktrees': [linked]})
            discovery.assert_called_once_with(entry['path'])
            observer.assert_not_called()
            status, raw = self.request(
                'GET', project_url + '/agents?worktree=0123456789abcdef&worktree=ffffffffffffffff',
            )
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(raw), result)
            observer.assert_called_once_with(entry['path'], paths=[linked['path']])
            self.assertEqual(self.request('GET', project_url + '/agents?worktree=/tmp')[0], 400)
            observer.assert_called_once()

    def test_invalid_inputs_and_origins(self):
        self.assertEqual(self.request('POST', '/api/projects', {'path': 'relative'})[0], 400)
        self.assertEqual(self.request('POST', '/api/projects', {'path': str(self.root / 'missing')})[0], 400)
        self.assertEqual(self.request('POST', '/api/projects', {}, {'Content-Type': 'text/plain'})[0], 415)
        self.assertEqual(self.request('POST', '/api/projects', {}, {'Content-Type': 'application/json', 'Origin': 'https://evil.example'})[0], 403)
        self.assertEqual(self.request('GET', '/api/projects', headers={'Host': 'evil.example'})[0], 403)
        self.assertEqual(self.request('POST', '/api/projects', ['not object'])[0], 400)

    def test_open_folder_uses_platform_file_manager(self):
        entry, _ = self.store.add(str(self.project))
        route = '/api/projects/' + entry['id'] + '/open'
        with patch('server.sys') as platform, patch('server.os.startfile', create=True) as startfile:
            platform.platform = 'win32'
            self.assertEqual(self.request('POST', route, {})[0], 200)
            startfile.assert_called_once_with(entry['path'])
            startfile.side_effect = OSError('File manager unavailable')
            self.assertEqual(self.request('POST', route, {})[0], 503)
        for name, opener in (('darwin', 'open'), ('linux', 'xdg-open')):
            with self.subTest(platform=name), patch('server.sys') as platform:
                platform.platform = name
                with patch('server.shutil.which', return_value=opener) as which, patch('server.subprocess.run') as run:
                    self.assertEqual(self.request('POST', route, {})[0], 200)
                    which.assert_called_once_with(opener)
                    run.assert_called_once_with([opener, entry['path']], capture_output=True, timeout=4, check=True)

    def test_static_traversal(self):
        self.assertEqual(self.request('GET', '/')[0], 200)
        (self.root / 'secret.txt').write_text('secret')
        self.assertEqual(self.request('GET', '/%2e%2e/secret.txt')[0], 404)
        self.assertEqual(self.request('GET', '/%2e%2e%5csecret.txt')[0], 404)

    def test_static_symlink_outside_static_root(self):
        secret = self.root / 'secret.txt'
        secret.write_text('secret')
        try:
            (self.static / 'link.txt').symlink_to(secret)
        except OSError as exc:
            if getattr(exc, 'winerror', None) == 1314:
                self.skipTest('Windows symlink creation requires Developer Mode or elevated privileges')
            raise
        self.assertEqual(self.request('GET', '/link.txt')[0], 404)

    def test_bad_store_is_not_overwritten_and_failed_save_rolls_back(self):
        malformed = self.root / 'bad.json'
        malformed.write_text('{bad')
        with self.assertRaises(RuntimeError):
            ProjectStore(malformed)
        self.assertEqual(malformed.read_text(), '{bad')
        with patch.object(self.store, 'save', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                self.store.add(str(self.project))
        self.assertEqual(self.store.list(), [])

    def test_git_handles_unborn_branch_rename_and_parent_repo(self):
        def git(*args):
            return subprocess.run(['git', '-C', str(self.project), *args], check=True, capture_output=True)
        git('init', '-q')
        git('config', 'user.name', 'Test')
        git('config', 'user.email', 'test@example.invalid')
        source = self.project / '파일 original.txt'
        source.write_text('one')
        unborn = git_snapshot(self.project)
        self.assertTrue(unborn['available'])
        self.assertIsNone(unborn['last_commit'])
        git('add', '.')
        git('commit', '-qm', 'First commit')
        git('mv', source.name, '파일 renamed.txt')
        (self.project / 'untracked file.txt').write_text('two')
        snapshot = git_snapshot(self.project)
        self.assertEqual(snapshot['changed_count'], 2)
        self.assertEqual({x['path'] for x in snapshot['files']}, {'파일 renamed.txt', 'untracked file.txt'})
        self.assertEqual(snapshot['last_commit']['message'], 'First commit')
        child = self.project / 'nested'
        child.mkdir()
        self.assertFalse(git_snapshot(child)['available'])

    def test_remaining_state_distinguishes_none_from_unrecorded(self):
        entry = ProjectStore.entry(self.project)
        handoff = self.project / 'HANDOFF.md'
        for text, expected in (
            ('## 남은 작업\n- 요청 범위의 잔여 작업 없음.', 'none'),
            ('## 목표\n- 화면 구현', 'unrecorded'),
            ('## 남은 작업\n- 미기록', 'unrecorded'),
            ('## 남은 작업\n- [x] 검증: 실행 확인', 'none'),
            ('## 남은 작업\n- API 확인', 'recorded'),
        ):
            with self.subTest(expected=expected):
                handoff.write_text(text, encoding='utf-8')
                self.assertEqual(project_snapshot(entry)['remaining_status'], expected)

    def test_running_server_reports_corrupt_store_without_overwriting(self):
        invalid = '{invalid'
        self.store.file.write_text(invalid)
        for method, route, data in (
            ('GET', '/api/projects', None),
            ('POST', '/api/projects', {'path': str(self.project)}),
        ):
            with self.subTest(method=method):
                status, raw = self.request(method, route, data)
                self.assertEqual(status, 500)
                self.assertIn('error', json.loads(raw))
                self.assertEqual(self.store.file.read_text(), invalid)

    def test_handoff_snapshot(self):
        (self.project / 'HANDOFF.md').write_text('## 목표\n- 화면 구현\n', encoding='utf-8')
        entry, _ = self.store.add(str(self.project))
        snapshot = project_snapshot(entry)
        self.assertTrue(snapshot['handoff_exists'])
        self.assertEqual(snapshot['sections']['goal'], ['화면 구현'])
        self.assertIsNotNone(snapshot['updated_at'])


if __name__ == '__main__':
    unittest.main()
