import os
from pathlib import Path
import shutil
import subprocess
import unittest
from tempfile import TemporaryDirectory
from unittest.mock import patch

from project_store import ProjectStore
from worktrees import _list_records, get_worktrees


@unittest.skipUnless(shutil.which('git'), 'Git is not installed')
class WorktreeDiscoveryTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name).resolve()
        self.root = self.directory / 'main repository'
        self.root.mkdir()
        self.git(self.root, 'init', '-q')
        self.git(self.root, '-c', 'user.email=test@example.invalid', '-c', 'user.name=Test',
                 'commit', '--allow-empty', '-qm', 'initial')

    def git(self, path, *arguments):
        return subprocess.run(['git', '-C', str(path), *arguments], capture_output=True, check=True)

    def test_linked_roots_with_spaces_unicode_and_detached_heads(self):
        linked = self.directory / '검토 작업'
        detached = self.directory / 'detached tree'
        self.git(self.root, 'worktree', 'add', '-qb', 'review', str(linked))
        self.git(self.root, 'worktree', 'add', '-q', '--detach', str(detached))

        worktrees = {entry['path']: entry for entry in get_worktrees(self.root)}
        self.assertEqual(worktrees, {
            str(linked): dict(ProjectStore.entry(linked), branch='review'),
            str(detached): dict(ProjectStore.entry(detached), branch=None),
        })
        main_branch = self.git(self.root, 'symbolic-ref', '--short', 'HEAD').stdout.decode().strip()
        from_linked = {entry['path']: entry for entry in get_worktrees(linked)}
        self.assertEqual(from_linked, {
            str(self.root): dict(ProjectStore.entry(self.root), branch=main_branch),
            str(detached): dict(ProjectStore.entry(detached), branch=None),
        })

    def test_missing_replaced_and_unregistered_paths_are_excluded(self):
        missing = self.directory / 'missing worktree'
        replaced = self.directory / 'replaced worktree'
        unrelated = self.directory / 'unrelated repo'
        nested = self.root / 'nested project'
        self.git(self.root, 'worktree', 'add', '-qb', 'missing', str(missing))
        self.git(self.root, 'worktree', 'add', '-qb', 'replaced', str(replaced))
        shutil.rmtree(missing)
        shutil.rmtree(replaced)
        for folder in (replaced, unrelated, nested):
            folder.mkdir()
        self.git(replaced, 'init', '-q')
        self.git(unrelated, 'init', '-q')
        self.assertEqual(get_worktrees(self.root), [])
        self.assertEqual(get_worktrees(nested), [])
        self.assertEqual(get_worktrees(missing), [])
        self.assertEqual(get_worktrees(unrelated), [])

    def test_old_git_falls_back_to_line_output(self):
        linked = self.directory / 'fallback candidate'
        self.git(self.root, 'worktree', 'add', '-qb', 'fallback', str(linked))
        original = subprocess.run

        def old_git(args, **kwargs):
            if args[-4:] == ['worktree', 'list', '--porcelain', '-z']:
                return subprocess.CompletedProcess(args, 129, b'', b"error: unknown switch `z'")
            return original(args, **kwargs)

        with patch('worktrees.subprocess.run', side_effect=old_git):
            self.assertEqual(get_worktrees(self.root), [
                dict(ProjectStore.entry(linked), branch='fallback'),
            ])


class WorktreeOutputTests(unittest.TestCase):
    @unittest.skipIf(os.name == 'nt', 'Windows paths cannot contain a newline')
    def test_null_output_preserves_newlines_and_skips_bare_and_prunable_entries(self):
        expected = Path('/repo/tree\nwith newline')
        records = [
            b'worktree /repo/main\0bare',
            b'worktree /repo/replaced\0HEAD 1\0prunable invalid gitdir',
            b'worktree ' + os.fsencode(expected) + b'\0HEAD 2\0branch refs/heads/topic',
        ]
        self.assertEqual(list(_list_records(b'\0\0'.join(records) + b'\0\0', b'\0')),
                         [(expected, 'topic')])
        self.assertEqual(list(_list_records(b'worktree ' + os.fsencode(expected) +
                                            b'\nHEAD 2\nbranch refs/heads/topic\n\n', b'\n')), [])
