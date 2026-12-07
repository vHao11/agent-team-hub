"""Validation and export of the catalog's portable UTF-8 file packages.

Nothing here reads paths from the server's filesystem or executes package code.
"""
from __future__ import annotations

import hashlib
import io
import json
import re
import zipfile

MAX_FILES = 100
MAX_BYTES = 2 * 1024 * 1024
CHECKSUM_FILE = 'TEAMHUB-SHA256SUMS.txt'
EXCLUDED_DIRS = {'.git', '.hg', '.svn', 'node_modules', '__pycache__', '.venv', 'venv', '.cache', '.pytest_cache', '.mypy_cache', '.tox'}
EXCLUDED_NAMES = {'.npmrc', '.pypirc', 'credentials', 'credentials.json', 'secrets.json', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519'}
SECRET_EXTENSIONS = ('.pem', '.key', '.p12', '.pfx', '.keystore')


class PackageError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def fail(code, message):
    raise PackageError(code, message)


def excluded_reason(path: str) -> str | None:
    parts = path.split('/')
    lower = [part.lower() for part in parts]
    if any(part in EXCLUDED_DIRS for part in lower[:-1]):
        return '版本控制、依赖或缓存目录'
    name = lower[-1]
    if name == '.env' or name.startswith('.env.') or name in EXCLUDED_NAMES or name.endswith(SECRET_EXTENSIONS):
        return '可能包含凭据的文件'
    return None


def validate_paths(files: dict[str, str], *, check_excluded: bool = True):
    seen = set()
    for path in files:
        if not isinstance(path, str) or not path or len(path) > 240 or '\\' in path or ':' in path or path.startswith('/'):
            fail('INVALID_PACKAGE_PATH', f'能力包路径不安全：{path!r}')
        parts = path.split('/')
        if any(not part or len(part) > 100 or part in ('.', '..') or re.search(r'[\x00-\x1f\x7f<>"|?*]', part)
               or part.endswith(('.', ' ')) or re.match(r'^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)', part, re.I)
               for part in parts):
            fail('INVALID_PACKAGE_PATH', f'能力包路径不安全：{path!r}')
        folded = path.casefold()
        if folded == CHECKSUM_FILE.casefold() or folded == '.teamhub-release.json':
            fail('INVALID_PACKAGE_PATH', f'文件名为 Hub 保留名称：{path}')
        if folded in seen:
            fail('INVALID_PACKAGE_PATH', f'能力包路径大小写冲突：{path}')
        seen.add(folded)
        if check_excluded and excluded_reason(path):
            fail('EXCLUDED_PACKAGE_FILE', f'未允许发布 {path}：{excluded_reason(path)}。请先移除并检查内容。')
    if any('/'.join(path.split('/')[:i]).casefold() in seen
           for path in files for i in range(1, len(path.split('/')))):
        fail('INVALID_PACKAGE_PATH', '能力包中文件路径与目录路径冲突。')


def validate_files(files: dict[str, str], *, check_excluded: bool = True):
    if not files:
        fail('EMPTY_PACKAGE', '请选择至少一个实际文件；空包不能发布。')
    if len(files) > MAX_FILES:
        fail('PACKAGE_TOO_LARGE', '单个能力包最多包含 100 个文本文件。')
    validate_paths(files, check_excluded=check_excluded)
    total = 0
    for path, content in files.items():
        if not isinstance(content, str) or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', content):
            fail('INVALID_PACKAGE_FILE', f'{path} 不是受支持的 UTF-8 文本文件。')
        try:
            total += len(content.encode('utf-8'))
        except UnicodeEncodeError:
            fail('INVALID_PACKAGE_FILE', f'{path} 包含无法编码的字符。')
    if total == 0:
        fail('EMPTY_PACKAGE', '所有文件均为空；空包不能发布。')
    if total > MAX_BYTES:
        fail('PACKAGE_TOO_LARGE', '能力包中的文本文件合计不得超过 2 MiB。')


def local_entry(value):
    if not isinstance(value, str):
        return ''
    return value[2:] if value.startswith('./') else value


def validate_release(kind: str, version: str, manifest: dict, files: dict[str, str]) -> dict:
    validate_files(files)
    if 'version' in manifest and manifest['version'] != version:
        fail('MANIFEST_MISMATCH', '清单版本与发布版本不一致。')
    if 'kind' in manifest and manifest['kind'] != kind:
        fail('MANIFEST_MISMATCH', '清单类型与目录类型不一致。')
    entry = manifest.get('entry')
    if not isinstance(entry, str) or not entry.strip() or entry not in files or not files[entry].strip():
        fail('ENTRY_NOT_FOUND', '请选择包内非空的入口文件。')
    if kind == 'skill' and entry != 'SKILL.md':
        fail('INVALID_SKILL_ENTRY', 'Skill 入口必须是根目录的 SKILL.md。')
    if kind == 'plugin':
        try:
            package = json.loads(files.get('package.json', ''))
        except (ValueError, TypeError):
            fail('INVALID_PLUGIN', '插件须包含有效的根目录 package.json。')
        if not isinstance(package, dict) or not isinstance(package.get('name'), str) or not package['name'].strip():
            fail('INVALID_PLUGIN', '插件 package.json 必须声明名称。')
        if package.get('version') != version:
            fail('MANIFEST_MISMATCH', '插件 package.json 的版本必须与发布版本一致。')
        main = local_entry(package.get('main'))
        if not main or main != entry:
            fail('INVALID_PLUGIN', '插件入口必须与 package.json 的 main 一致，且是包内文件。')
        for field in ('dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'engines'):
            obj = package.get(field, {})
            if not isinstance(obj, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in obj.items()):
                fail('INVALID_PLUGIN', f'package.json 中的 {field} 必须是字符串映射。')
        dsh = package.get('dsh')
        if dsh is not None:
            if not isinstance(dsh, dict) or not isinstance(dsh.get('bundle'), dict):
                fail('INVALID_PLUGIN', 'DSH 插件须在 package.json 中声明 dsh.bundle.patch。')
            patch = local_entry(dsh['bundle'].get('patch'))
            if not patch or patch not in files or not files[patch].strip():
                fail('ENTRY_NOT_FOUND', 'DSH 插件声明的 bundle patch 不在包内或为空。')
    result = dict(manifest)
    result['file_sha256'] = {path: hashlib.sha256(content.encode('utf-8')).hexdigest() for path, content in sorted(files.items())}
    return result


def release_zip(files: dict[str, str]) -> bytes:
    # Historical releases remain readable as JSON; never create unsafe ZIP entries.
    validate_files(files, check_excluded=False)
    output = io.BytesIO()
    sums = []
    with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for path, content in sorted(files.items()):
            raw = content.encode('utf-8')
            archive.writestr(path, raw)
            sums.append(f'{hashlib.sha256(raw).hexdigest()}  {path}\n')
        archive.writestr(CHECKSUM_FILE, ''.join(sums).encode('utf-8'))
    return output.getvalue()
