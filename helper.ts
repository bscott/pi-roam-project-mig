// Sent as argv to an isolated Python interpreter, never interpolated into shell text.
// A stream of JSON headers and fixed-length file bodies avoids tar extraction semantics
// (hard links, devices, ownership, traversal) and a dependency on a shared filesystem.
export const helper = String.raw`
import sys, os, json, hashlib, shutil, stat, subprocess
from pathlib import Path

op, folder, spool, option = sys.argv[1:]
root = Path(folder)
os.umask(0o077)
marker = root / '.pi-migration-incomplete'

def complete():
    require(not os.path.lexists(marker), 'Incomplete transfer: inspect the folder before using it')

def require(ok, message):
    if not ok:
        raise ValueError(message)

def ignored_paths():
    if option == 'all' or not (root/'.git').is_dir():
        return set()
    cmd = ['git','-c','core.fsmonitor=false','ls-files','-z','-i','--others','--exclude-standard','--directory']
    out = subprocess.check_output(cmd, cwd=root, env={k:v for k,v in os.environ.items() if not k.startswith('GIT_')})
    return {os.fsdecode(p).rstrip('/') for p in out.split(b'\0') if p}

def skip(name):
    n = name.lower()
    return (n in {'.env','.ssh','.gnupg','.aws','.npmrc','.netrc','.pypirc','.git-credentials',
                  'id_rsa','id_ed25519','node_modules','.venv','__pycache__','.ds_store'}
            or n.startswith('.env.') or n.endswith(('.key','.pem','.p12','.pfx')))

def safe_link(target):
    require(target and not os.path.isabs(target) and '..' not in Path(target).parts,
            'Absolute or parent-relative symlink not supported: '+target)

def entries(base, ignored, counts, filtering):
    for p in sorted(base.iterdir()):
        if not filtering and p == marker: continue
        rel = p.relative_to(root).as_posix()
        mode = p.lstat().st_mode
        if filtering and (rel in ignored or skip(p.name)):
            counts['excluded'] += 1
            continue
        if p.name == '.git':
            require(p.parent == root and stat.S_ISDIR(mode), 'Linked worktrees, submodules and nested repos are unsupported')
        if stat.S_ISDIR(mode):
            yield [rel,'dir',0,0],p
            yield from entries(p, ignored, counts, filtering)
        elif stat.S_ISLNK(mode):
            target = os.readlink(p)
            safe_link(target)
            yield [rel,'link',target,0],p
        else:
            require(stat.S_ISREG(mode), 'Not a regular file: '+rel)
            yield [rel,'file',p.stat().st_size,mode & 0o777],p

def scan(output=None, filtering=True):
    require(root.is_dir() and root.resolve() not in (Path('/'), Path.home().resolve()), 'Choose a project directory, not a home or filesystem root')
    if filtering:
        complete()
        require(root.resolve() not in Path('/tmp').resolve().parents and root.resolve() != Path('/tmp').resolve(), 'Cannot move the temporary directory')
        require(not (root/'.git').is_symlink(), 'Git metadata must be local')
        require(not (root/'.git/objects/info/alternates').exists() and not (root/'.git/worktrees').exists(), 'Shared Git object stores or linked worktrees are unsupported')
    counts = dict(files=0, bytes=0, excluded=0, git=(root/'.git').is_dir())
    h = hashlib.sha256()
    def emit(data):
        h.update(data)
        if output is not None: output.write(data)
    for head,p in entries(root, ignored_paths() if filtering else set(), counts, filtering):
        emit(json.dumps(head, separators=(',',':')).encode()+b'\n')
        if head[1] == 'dir': continue
        counts['files'] += 1
        if head[1] == 'link': continue
        size = head[2]
        counts['bytes'] += size
        with os.fdopen(os.open(p, os.O_RDONLY | os.O_NOFOLLOW),'rb') as f:
            while size:
                data = f.read(min(size, 1024*1024))
                require(data, 'Source changed: '+head[0])
                size -= len(data)
                emit(data)
            require(not f.read(1), 'Source changed: '+head[0])
    return dict(counts,digest=h.hexdigest())

def unpack():
    # Reserve a new directory atomically. Never merge into an existing tree.
    root.mkdir(mode=0o700)
    marker.touch(exist_ok=False)
    with open(spool,'rb') as f:
        while True:
            header = f.readline(65536)
            if not header: break
            rel,kind,value,mode = json.loads(header)
            require(all(s not in ('','.','..') for s in rel.split('/')), 'Unsafe path')
            p = root / rel
            require(p.parent.resolve(strict=True) == p.parent, 'Unsafe parent')
            if kind == 'dir': p.mkdir()
            elif kind == 'link':
                safe_link(value)
                p.symlink_to(value)
            else:
                require(kind == 'file' and isinstance(value,int) and value >= 0, 'Invalid file')
                with p.open('xb') as w:
                    while value:
                        data = f.read(min(value,1024*1024))
                        require(data, 'Truncated transfer')
                        value -= len(data)
                        w.write(data)
                    os.fchmod(w.fileno(), mode & 0o777)
    result = scan(filtering=False)
    require(result['digest'] == option, 'Destination verification failed')
    return result

def run():
    if op == 'existing':
        require(root.is_dir(), 'Destination folder does not exist')
        complete()
        return dict(path=str(root.resolve(strict=True)))
    if op == 'check':
        require(not os.path.lexists(root), 'Destination exists. Choose another name or Rebind.')
        parent = root.parent.resolve(strict=True)
        require(parent.is_dir() and os.access(parent, os.W_OK), 'Destination parent must be writable')
        require(shutil.disk_usage(parent).free >= int(option), 'Not enough free space on destination')
        return dict(path=str(parent / root.name))
    if op == 'verify': return scan()
    if op == 'scan':
        result = scan()
        require(shutil.disk_usage('/tmp').free >= result['bytes'], 'Not enough free space in source /tmp')
        return result
    if op == 'pack':
        with open(spool,'xb') as out:
            result = scan(out)
            result['length'] = out.tell()
            return result
    if op == 'reserve':
        with open(spool,'xb'): pass
    elif op == 'unpack': return unpack()
    elif op == 'complete': marker.unlink()
    elif op == 'clean': os.unlink(spool)
    else: raise ValueError('Unknown operation')
    return {}

try:
    print(json.dumps(run()))
except Exception as e:
    sys.exit(str(e))
`;
