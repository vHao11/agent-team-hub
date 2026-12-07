#!/usr/bin/env python3
"""Create a portable Hub selection from a local directory without following links."""
from __future__ import annotations

import argparse
import json
import os
import stat
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
from teamhub.capability_packages import PackageError, excluded_reason, validate_files  # noqa: E402


def is_link(info):
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0) & 0x400)


def check_ancestors(path):
    for part in (path, *path.parents):
        if is_link(part.lstat()):
            raise ValueError(f'路径包含符号链接或 Windows 重解析点：{part}')


def collect(root):
    files, skipped = {}, []

    def walk(directory, prefix=''):
        with os.scandir(directory) as entries:
            for entry in sorted(entries, key=lambda item: item.name):
                relative = f'{prefix}/{entry.name}' if prefix else entry.name
                # Windows DirEntry.stat() may report zero device/inode values.
                info = os.stat(entry.path, follow_symlinks=False)
                if is_link(info):
                    raise ValueError(f'不能打包符号链接或 Windows 重解析点：{relative}')
                if stat.S_ISDIR(info.st_mode):
                    reason = excluded_reason(relative + '/placeholder')
                    if reason:
                        skipped.append(f'{relative}/（{reason}）')
                    else:
                        walk(entry.path, relative)
                elif stat.S_ISREG(info.st_mode):
                    reason = excluded_reason(relative)
                    if reason:
                        skipped.append(f'{relative}（{reason}）')
                        continue
                    if info.st_size > 2 * 1024 * 1024:
                        raise ValueError(f'文件超过 2 MiB：{relative}')
                    flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0)
                    with os.fdopen(os.open(entry.path, flags), 'rb') as handle:
                        actual = os.fstat(handle.fileno())
                        if is_link(actual) or (actual.st_dev, actual.st_ino) != (info.st_dev, info.st_ino):
                            raise ValueError(f'文件在读取时发生变化：{relative}')
                        try:
                            files[relative] = handle.read(2 * 1024 * 1024 + 1).decode('utf-8')
                        except UnicodeDecodeError as error:
                            raise ValueError(f'只支持 UTF-8 文本文件：{relative}') from error
                else:
                    raise ValueError(f'不支持的特殊文件：{relative}')

    walk(root)
    validate_files(files)
    return files, skipped


def main():
    parser = argparse.ArgumentParser(description='在选择的本机目录中检查链接并生成 Hub 文本包。')
    parser.add_argument('source', help='Skill 或插件目录')
    parser.add_argument('--output', required=True, help='新建的 .teamhub.json 文件（不能在来源目录内）')
    args = parser.parse_args()
    try:
        root = Path(os.path.abspath(args.source))
        check_ancestors(root)
        if not root.is_dir():
            raise ValueError('来源必须是已有目录。')
        output = Path(os.path.abspath(args.output))
        check_ancestors(output.parent)
        if output == root or root in output.parents:
            raise ValueError('输出文件必须位于来源目录之外。')
        files, skipped = collect(root)
        document = {'format': 'teamhub-local-files-v1', 'files': files, 'excluded': skipped}
        with output.open('x', encoding='utf-8', newline='\n') as handle:
            json.dump(document, handle, ensure_ascii=False, indent=2)
            handle.write('\n')
        print(f'已创建 {output}：{len(files)} 个文件。请在网页选择这个本机包并检查清单。')
        if skipped:
            print('未打包以下文件或目录：')
            for name in skipped:
                print('  ' + name)
    except (OSError, ValueError, PackageError) as error:
        parser.exit(1, f'打包失败：{error}\n')


if __name__ == '__main__':
    main()
