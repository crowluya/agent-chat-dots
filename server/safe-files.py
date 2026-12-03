"""Read-only filesystem helper. No shell, writes, or caller-selected commands.

POSIX: every component is opened relative to a pinned directory descriptor.
Windows: deliberately unavailable until verified on a real host.
The parent supplies a canonical, registered root; no browser absolute paths.
"""
import sys, os, json, stat


def emit(value):
    sys.stdout.buffer.write((json.dumps(value, ensure_ascii=False) + '\n').encode())
    sys.stdout.buffer.flush()


def version(s):
    return f'{s.st_dev}:{s.st_ino}:{s.st_size}:{s.st_mtime_ns}:{s.st_ctime_ns}'


handles = []


def safe_open(root, rel, directory=False):
    parts = rel.split('/') if rel else []
    if any(x in ('', '.', '..') or ':' in x or '\\' in x or '\x00' in x for x in parts):
        raise PermissionError('Invalid relative path')
    if os.name == 'nt':
        raise PermissionError('Windows adapter not enabled')
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    handles.append(fd)
    for i, part in enumerate(parts):
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        if i < len(parts)-1 or directory:
            flags |= os.O_DIRECTORY
        fd = os.open(part, flags, dir_fd=fd)
        handles.append(fd)
    return fd


try:
    request = json.loads(sys.stdin.buffer.readline(16384))
    root, rel, action = request['root'], request.get('path', ''), request['action']
    if action not in ('list', 'preview'):
        raise PermissionError('Unsupported action')
    fd = safe_open(root, rel, action == 'list')
    s = os.fstat(fd)
    if request.get('rootIdentity'):
        rs = os.fstat(handles[0])
        if request['rootIdentity'] != f'{rs.st_dev}:{rs.st_ino}':
            raise PermissionError('Root identity changed')
    if action == 'list':
        if not stat.S_ISDIR(s.st_mode):
            raise NotADirectoryError()
        rows = []
        if request.get('expectedVersion') and request['expectedVersion'] != version(s):
            emit(dict(error=409)); sys.exit(0)
        source = fd if os.name != 'nt' else os.path.join(root, *rel.split('/'))
        with os.scandir(source) as it:
            for entry in it:
                if len(rows) >= 20000:
                    emit(dict(error=413)); sys.exit(0)
                try:
                    e = entry.stat(follow_symlinks=False)
                    link = stat.S_ISLNK(e.st_mode) or bool(getattr(e, 'st_file_attributes', 0) & 0x400)
                    rows.append(dict(name=entry.name, kind='link' if link else 'directory' if stat.S_ISDIR(e.st_mode) else 'file' if stat.S_ISREG(e.st_mode) else 'special', size=e.st_size, modified=e.st_mtime))
                except OSError:
                    rows.append(dict(name=entry.name, kind='unavailable', size=0))
        if version(os.fstat(fd)) != version(s):
            emit(dict(error=409)); sys.exit(0)
        emit(dict(entries=rows, version=version(s)))
    else:
        if not stat.S_ISREG(s.st_mode):
            emit(dict(error=415)); sys.exit(0)
        metadata = dict(size=s.st_size, modified=s.st_mtime, version=version(s))
        if request.get('expectedVersion') and request['expectedVersion'] != version(s):
            emit(dict(error=409)); sys.exit(0)
        if s.st_size > 2 * 1024 * 1024:
            emit(dict(**metadata, unsupported='文件超过 2 MiB 文本预览上限')); sys.exit(0)
        chunks = []
        remaining = s.st_size
        while remaining:
            chunk = os.read(fd, min(65536, remaining))
            if not chunk:
                raise RuntimeError('File changed')
            chunks.append(chunk)
            remaining -= len(chunk)
        data = b''.join(chunks)
        if version(os.fstat(fd)) != version(s):
            emit(dict(error=409)); sys.exit(0)
        try:
            if b'\x00' in data:
                raise UnicodeError()
            text = data.decode('utf-8-sig', errors='strict')
            emit(dict(**metadata, text=text))
        except UnicodeError:
            emit(dict(**metadata, unsupported='此文件不是 UTF-8 文本，暂不支持预览'))
except (PermissionError, OSError, ValueError, KeyError):
    sys.stderr.write('403'); sys.exit(3)
except Exception:
    sys.stderr.write('409'); sys.exit(4)
finally:
    for fd in reversed(handles):
        try:
            os.close(fd)
        except OSError:
            pass
