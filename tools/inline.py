import io, shutil, hashlib, re
html = open('/tmp/sa4/index.html').read()
# The build now emits the css inline (minified) already; only inline it here if
# the template still points at the stylesheet.
if '<link rel="stylesheet" href="/src/app.css">' in html:
    css = open('/home/user/circuit-lens/src/app.css').read()
    html = html.replace('<link rel="stylesheet" href="/src/app.css">', '<style>\n'+css+'\n</style>', 1)
for p in ('dist/index.html', 'site/index.html', 'deploy/index.html'):
    open('/home/user/circuit-lens/'+p, 'w').write(html)
print(len(html.encode()), hashlib.sha1(html.encode()).hexdigest()[:10], '-> dist, site, deploy')
