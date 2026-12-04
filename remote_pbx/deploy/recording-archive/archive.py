#!/usr/bin/env python3
"""Copy completed PBX recordings to a dedicated FTP home. Never delete local audio."""
import argparse, ftplib, hashlib, json, os, pathlib, sqlite3, stat, time, uuid

def open_recordings(root):
    result = set()
    for proc in pathlib.Path('/proc').glob('[0-9]*/fd'):
        try:
            for fd in proc.iterdir():
                try:
                    target = os.readlink(fd)
                    if target.startswith(str(root) + '/'): result.add(target)
                except OSError: pass
        except OSError: pass
    return result

def signature(p):
    s = p.stat()
    return (s.st_size, s.st_mtime_ns)

def remote_name(relative, digest):
    # Content addressed names preserve older versions if a recording is amended.
    return str(pathlib.PurePosixPath(relative).with_name(pathlib.PurePosixPath(relative).stem + '--' + digest[:16] + pathlib.PurePosixPath(relative).suffix))

def mkdirs(ftp, relative):
    for part in pathlib.PurePosixPath(relative).parts:
        if part in ('', '.', '..') or '\n' in part or '\r' in part: raise ValueError('Unsafe archive path')
        try: ftp.cwd(part)
        except ftplib.error_perm:
            ftp.mkd(part); ftp.cwd(part)

def transfer(ftp, source, remote, rate):
    parent = str(pathlib.PurePosixPath(remote).parent)
    ftp.cwd('/'); mkdirs(ftp, parent)
    name = pathlib.PurePosixPath(remote).name
    expected = hashlib.sha256()
    with source.open('rb') as f:
        while chunk := f.read(1024 * 1024): expected.update(chunk)
    digest = expected.hexdigest()
    def read_hash(name):
        h = hashlib.sha256()
        ftp.retrbinary('RETR ' + name, h.update, blocksize=131072)
        return h.hexdigest()
    try:
        if read_hash(name) == digest: return digest
        raise RuntimeError('Existing archive has different content; refusing replacement')
    except ftplib.error_perm as e:
        if not str(e).startswith('550'): raise
    temporary = '.' + name + '.upload'
    start, sent = time.monotonic(), 0
    def throttle(block):
        nonlocal sent
        sent += len(block)
        delay = sent / rate - (time.monotonic() - start)
        if delay > 0: time.sleep(delay)
    try:
        with source.open('rb') as f: ftp.storbinary('STOR ' + temporary, f, blocksize=131072, callback=throttle)
        if read_hash(temporary) != digest: raise RuntimeError('NAS checksum verification failed')
        ftp.rename(temporary, name)
    except Exception:
        try: ftp.delete(temporary)
        except Exception: pass
        raise
    return digest

def run(config):
    root = pathlib.Path(config['source']).resolve(strict=True)
    state = pathlib.Path(config['state']); state.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(state)
    db.execute('CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY,size INTEGER,mtime_ns INTEGER,sha256 TEXT,remote TEXT,verified_at REAL)')
    opened = open_recordings(root)
    files = []
    for directory, dirs, names in os.walk(root, followlinks=False):
        dirs[:] = [d for d in dirs if not (pathlib.Path(directory)/d).is_symlink()]
        for name in names:
            p = pathlib.Path(directory)/name
            if p.is_symlink() or p.suffix.lower() not in ('.wav','.mp3','.gsm','.ogg','.flac','.sln','.sln16'): continue
            if '\r' in str(p) or '\n' in str(p): continue
            files.append(p)
    copied = skipped = 0; total_bytes = 0; started = time.monotonic()
    ftp = ftplib.FTP(timeout=20)
    try:
        ftp.connect(config['host'], config.get('port',21)); ftp.login(config['username'], config['password'])
        ftp.set_pasv(True)
        for p in sorted(files):
            if copied >= config.get('max_files',250) or time.monotonic()-started > config.get('max_run_seconds',240): break
            before = signature(p); relative = p.relative_to(root).as_posix()
            if str(p) in opened or time.time()-before[1]/1e9 < config.get('min_age_seconds',120): skipped += 1; continue
            old = db.execute('SELECT size,mtime_ns FROM files WHERE path=?',(relative,)).fetchone()
            if old == before: continue
            with p.open('rb') as source: digest = hashlib.file_digest(source, 'sha256').hexdigest()
            remote = config.get('remote_root','gravacoes') + '/' + remote_name(relative,digest)
            actual = transfer(ftp,p,remote,config.get('max_bytes_per_second',4194304))
            if actual != digest or signature(p) != before or str(p) in open_recordings(root):
                skipped += 1; continue
            db.execute('INSERT OR REPLACE INTO files VALUES(?,?,?,?,?,?)',(relative,*before,digest,remote,time.time()));db.commit()
            copied += 1;total_bytes += before[0]
        # Keep a recoverable index beside the audio, even if the PBX VM is lost.
        import io
        records = [dict(zip(('original','size','mtime_ns','sha256','remote','verified_at'), row)) for row in db.execute('SELECT path,size,mtime_ns,sha256,remote,verified_at FROM files ORDER BY path')]
        manifest = json.dumps({'format':1,'files':records},ensure_ascii=False).encode('utf8')
        ftp.cwd('/'); mkdirs(ftp,config.get('remote_root','gravacoes'))
        ftp.storbinary('STOR .index.json.upload',io.BytesIO(manifest))
        check=hashlib.sha256();ftp.retrbinary('RETR .index.json.upload',check.update)
        if check.digest()!=hashlib.sha256(manifest).digest(): raise RuntimeError('Archive index verification failed')
        ftp.rename('.index.json.upload','index.json')
        count, size = db.execute('SELECT count(*),coalesce(sum(size),0) FROM files').fetchone()
        summary = dict(ok=True, copied=copied, copied_bytes=total_bytes, total_verified=count, verified_bytes=size, discovered=len(files), skipped_active_or_recent=skipped, checked_at=time.time())
        temp=state.parent/'status.json.next';temp.write_text(json.dumps(summary));os.replace(temp,state.parent/'status.json');print(json.dumps(summary),flush=True)
    finally:
        try: ftp.quit()
        except Exception: ftp.close()
        db.close()

if __name__ == '__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--config',required=True);args=parser.parse_args()
    try: run(json.loads(pathlib.Path(args.config).read_text()))
    except Exception as error:
        # Do not print credentials or server responses containing login details.
        print(json.dumps({'ok':False,'error_type':type(error).__name__,'message':'Archive incomplete; local recordings preserved. Next scheduled run will retry.'}),flush=True)
        raise SystemExit(1)
