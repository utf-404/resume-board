"""Discover additional worktrees belonging to a registered Git worktree."""

import os
from pathlib import Path
import subprocess
from time import monotonic

from project_store import ProjectStore


def _list_records(output, separator):
    for record in output.split(separator * 2):
        first, *attributes = record.split(separator)
        if not first.startswith(b'worktree '):
            continue
        fields = {}
        for line in attributes:
            name, _, value = line.partition(b' ')
            fields[name] = value
        if b'bare' in fields or b'prunable' in fields:
            continue
        if separator != b'\0' and fields.keys() - {b'HEAD', b'branch', b'detached', b'locked'}:
            continue
        if b'HEAD' not in fields:
            continue
        path = Path(os.fsdecode(first.removeprefix(b'worktree ')))
        branch = fields.get(b'branch', b'').removeprefix(b'refs/heads/')
        if path.is_absolute():
            yield path, branch.decode('utf-8', errors='replace') or None


def get_worktrees(path):
    """Return selectable worktrees. The registered worktree is always implicit."""
    deadline = monotonic() + 3
    env = os.environ.copy()
    for variable in ('GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_IMPLICIT_WORK_TREE'):
        env.pop(variable, None)
    env['LC_ALL'] = 'C'

    def git(directory, *arguments):
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise subprocess.TimeoutExpired('git', 3)
        return subprocess.run(['git', '-C', str(directory), *arguments], env=env,
                              stdin=subprocess.DEVNULL, capture_output=True, timeout=remaining)

    def common_dir(directory):
        result = git(directory, 'rev-parse', '--is-inside-work-tree', '--show-prefix', '--git-common-dir')
        newline = b'\r\n' if result.stdout.startswith(b'true\r\n') else b'\n'
        inside_root = b'true' + newline * 2
        if result.returncode or not result.stdout.startswith(inside_root):
            return None
        common = result.stdout[len(inside_root):].removesuffix(newline)
        return (directory / os.fsdecode(common)).resolve(strict=True) if common else None

    try:
        root = Path(path).resolve(strict=True)
        expected = common_dir(root)
        if expected is None:
            return []
        result = git(root, 'worktree', 'list', '--porcelain', '-z')
        separator = b'\0'
        if result.returncode and b"unknown switch `z'" in result.stderr:
            result = git(root, 'worktree', 'list', '--porcelain')
            separator = b'\r\n' if os.name == 'nt' and b'\r\n' in result.stdout else b'\n'
        if result.returncode:
            return []
    except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired):
        return []

    worktrees = []
    seen = {root}
    for candidate, branch in _list_records(result.stdout, separator):
        try:
            candidate = candidate.resolve(strict=True)
            if not candidate.is_dir() or candidate in seen or common_dir(candidate) != expected:
                continue
            entry = ProjectStore.entry(candidate)
        except subprocess.TimeoutExpired:
            break
        except (OSError, RuntimeError, ValueError):
            continue
        seen.add(candidate)
        worktrees.append(dict(entry, branch=branch))
    return worktrees
