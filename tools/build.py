import base64,gzip,os,re,subprocess
SRC='/home/user/circuit-lens'
order=['solver','netlist','flow','schematic','three','plot','analyses','library','ai','store','auth','accounts','tutor','ui']
js=b''
for n in order:
    js += open(f'/tmp/min3/{n}.js','rb').read() + b'\n'
open('/tmp/bundle2.js','wb').write(js)
print('bundle', len(js))
# CSS
css=subprocess.run(['node','node_modules/.bin/terser','src/app.css','--minify'],cwd=SRC,capture_output=True,text=True).stdout.strip()
if not css:
    import re as _re
    css=_re.sub(r'/\*.*?\*/','',open(f'{SRC}/src/app.css').read(),flags=_re.S)
    css=_re.sub(r'\s+',' ',css); css=_re.sub(r'\s*([{};:,>])\s*',r'\1',css)
# fix the hidden keyrow bug in css
if '.keyrow[hidden]' not in css:
    css=css.replace('.keyrow{display:flex','.keyrow[hidden]{display:none}.keyrow{display:flex',1)
print('css',len(css), '| keyrow fix:', '.keyrow[hidden]' in css)
html=open(f'{SRC}/index.html').read()
# The template has no <style> block; insert one just before </head>. The old
# regex (<style>.*?</style>) matched nothing here and, worse, could truncate the
# css itself because the css text contains the literal characters "</style>"
# inside a comment. Build the style element by plain concatenation instead.
html=html.replace('</head>', '<style>'+css+'</style>\n</head>', 1)

html=re.sub(r'<script src="/src/[a-z0-9]+\.js"></script>\n?','',html)
# boot hook
js2=js.replace(b'window.addEventListener("DOMContentLoaded",o)', b'window.__clBoot=o;')
if js2==js:
    js2=re.sub(rb'addEventListener\("DOMContentLoaded",\s*(\w+)\)',rb'window.__clBoot=\1;',js)
    assert js2!=js, 'boot hook not found'
_c=gzip.compress(js2,9)
gz=bytearray(_c); gz[4:8]=b'\x00\x00\x00\x00'   # mtime=0 -> reproducible
gz=bytes(gz)
b64=base64.b64encode(gz).decode()
print('gz',len(gz),'b64',len(b64))
loader=f'''<script>
(function(){{
var B64="{b64}";
try{{var s=atob(B64),n=s.length,u=new Uint8Array(n);for(var i=0;i<n;i++)u[i]=s.charCodeAt(i);
  var st=new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"));
  new Response(st).text().then(function(src){{(0,eval)(src);if(window.__clBoot)window.__clBoot();}})
   .catch(function(e){{document.title="load error";console.error(e);}});
}}catch(e){{console.error(e);}}
}})();
</script>
'''
# ---- the built-in key -------------------------------------------------
# The page works with no key at all (the library simulates fully). When the
# owner supplies one at build time it is written here as window.CL_DEFAULT_KEY
# and every online feature uses it for signed-in students, under a daily cap.
# A key in a public page is readable by anyone: the gate and the cap are the
# real protection, not obscurity. Never commit the key to source — pass it in.
_key = os.environ.get('CL_DEFAULT_KEY', '').strip()
if _key:
    assert re.match(r'^(AIza[0-9A-Za-z_\-]{20,}|AQ\.[0-9A-Za-z_\-\.]{20,})$', _key), \
        'CL_DEFAULT_KEY does not look like a Google API key'
    html = html.replace('</body>',
        '<script>window.CL_DEFAULT_KEY=' + repr(_key).replace("'", '"') + ';</script>\n</body>')
    print('default key injected:', _key[:6] + '…' + _key[-4:])
else:
    print('default key: none supplied (page runs on the library + student keys)')

html=html.replace('</body>', loader+'\n</body>')
os.makedirs('/tmp/sa4',exist_ok=True)
open('/tmp/sa4/index.html','w').write(html)
print('page', len(html))
