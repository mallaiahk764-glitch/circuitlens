#!/usr/bin/env python3
"""Publish files to GitHub with the Contents API.

A fine-grained PAT cannot `git push` here ("Invalid username or token"), but
the REST API accepts it, so every file goes up one PUT at a time, carrying the
existing blob `sha` for updates.

Usage:
    GH_TOKEN=github_pat_xxx python3 tools/publish.py dist/index.html BUILD.md ...
    GH_TOKEN=... python3 tools/publish.py --all          # dist + sources + tests

Token is passed in the environment and never written to disk or echoed.
"""
import base64, json, os, sys, urllib.request, hashlib

REPO = 'mallaiahk764-glitch/circuitlens'
BRANCH = 'main'
API = 'https://api.github.com/repos/' + REPO + '/contents/'

# NOTE: the repository root index.html IS the built page (GitHub Pages serves
# the repo root). The source template lives in dev/index.html and must never be
# published to the root: doing so replaces the app with a page that only links
# to /src/*.js, which 404s on a project-site URL.
ALL = [
    'dist/index.html', 'README.md', 'BUILD.md', '.gitignore',
    'package.json', 'package-lock.json', 'vercel.json', 'dev/index.html',
    'docs/google-sign-in.md', 'docs/shared-ai.md',
    'api/ai.js', 'api/explain.js', 'api/read-circuit.js',
    'api/_lib/ai.js', 'api/_lib/security.js',
] + [
    'src/' + n + '.js' for n in ('solver', 'netlist', 'flow', 'schematic',
                                 'three', 'plot', 'analyses', 'library', 'ai',
                                 'store', 'auth', 'accounts', 'tutor', 'ui')
] + ['src/app.css'] + [
    'tests/' + n for n in ('nodal_audit.test.js', 'assignment1.test.js',
                           'accounts.test.js', 'api_security.test.js',
                           'scr.test.js', 'browser_check.py', 'site_structure.py')
] + ['tools/build.py', 'tools/inline.py', 'tools/publish.py']


def call(url, method='GET', payload=None, token=None):
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header('Accept', 'application/vnd.github+json')
    # Classic PATs are rejected with "Bearer" by this API ("Bad credentials")
    # and accepted with "token". Accept either kind of token transparently.
    req.add_header('Authorization', 'token ' + token)
    if data:
        req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b'{}')


def sha_of(path):
    """git blob sha1 of the working file, to match the API's existing sha."""
    b = open(path, 'rb').read()
    h = hashlib.sha1(b'blob %d\0' % len(b))
    h.update(b)
    return h.hexdigest()


def remote_sha(path, token):
    st, js = call(API + path + '?ref=' + BRANCH, token=token)
    return js.get('sha') if st == 200 else None


def remote_size(path, token):
    st, js = call(API + path + '?ref=' + BRANCH, token=token)
    return js.get('size') if st == 200 else None


# local file -> path in the repository. The built page must land on the root
# index.html (that is what Pages serves); publishing it under dist/ would leave
# the template in place.
TARGET = {
    'dist/index.html': 'index.html',
}


def put(path, token):
    target = TARGET.get(path, path)
    if not os.path.exists(path):
        print('  skip  %-30s (no such file)' % path)
        return True
    local = sha_of(path)
    cur = remote_sha(target, token)
    # Size alone is not a safe skip test: the 11,153-byte template and the
    # 11,353-byte source kept the same length while differing in content, so a
    # stale remote was reported as "same" and the deploy stayed wrong. Never
    # trust one signal for "nothing to do".
    rsize = remote_size(target, token)
    lsize = os.path.getsize(path)
    if cur == local and rsize == lsize:
        print('  same  %-30s' % path)
        return True
    if cur == local and rsize is not None and rsize != lsize:
        # Same blob sha but a different byte count means the remote copy is not
        # what we think it is; fall through and overwrite it.
        print('  !     %-30s remote %d B, local %d B — forcing' % (path, rsize, lsize))
    payload = {'message': 'Update ' + os.path.basename(path),
               'content': base64.b64encode(open(path, 'rb').read()).decode(),
               'branch': BRANCH}
    if cur:
        payload['sha'] = cur
    st, js = call(API + target, 'PUT', payload, token)
    ok = st in (200, 201)
    print('  %s  %-30s %s %s' % ('sent' if ok else 'FAIL',
                                 path + ('' if target == path else ' -> ' + target),
                                 st, '' if ok else js.get('message', '')))
    return ok


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    token = os.environ.get('GH_TOKEN') or os.environ.get('GITHUB_TOKEN')
    if not token:
        sys.exit('set GH_TOKEN to a fine-grained PAT with Contents:write')
    files = ALL if '--all' in sys.argv or not args else args
    ok = True
    for f in files:
        ok = put(f, token) and ok
    print('published' if ok else 'FAILED')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
