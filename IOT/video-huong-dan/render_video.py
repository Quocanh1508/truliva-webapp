"""Render huong-dan-lap-esp32.html to MP4 (or one PNG still).

py render_video.py <page.html> <out.mp4|out.png> [still_seconds]
Reuses launch/serve/find_ffmpeg from the minimal-graphics skill.
"""
import os, shutil, subprocess, sys, tempfile
sys.path.insert(0, os.path.expanduser('~/.claude/skills/minimal-graphics/scripts'))
from render import find_ffmpeg, launch, serve
from playwright.sync_api import sync_playwright

page_path, out = sys.argv[1], sys.argv[2]
still = float(sys.argv[3]) if len(sys.argv) > 3 else None
FPS = 24

root = tempfile.mkdtemp(prefix='esp32-video-')
shutil.copy(page_path, os.path.join(root, 'index.html'))
port = serve(root)
with sync_playwright() as p:
    browser, _ = launch(p, gpu=True)
    page = browser.new_page(viewport={'width': 1920, 'height': 1080})
    page.on('pageerror', lambda e: print('page error:', e))
    page.goto('http://127.0.0.1:%d/index.html' % port)
    page.wait_for_function('window.ready === true')
    dur = page.evaluate('window.DURATION')
    shot = lambda t, kind: (page.evaluate('t => window.render(t)', t),
                            page.screenshot(type=kind, **({'quality': 92} if kind == 'jpeg' else {})))[1]
    if still is not None:
        open(out, 'wb').write(shot(still, 'png'))
    else:
        n = int(dur * FPS)
        enc = subprocess.Popen([find_ffmpeg(), '-v', 'error', '-y', '-f', 'image2pipe', '-framerate', str(FPS),
                                '-c:v', 'mjpeg', '-i', '-', '-vf', 'format=yuv420p', '-c:v', 'libx264',
                                '-preset', 'medium', '-crf', '20', '-movflags', '+faststart', out],
                               stdin=subprocess.PIPE)
        for i in range(n):
            enc.stdin.write(shot(i / FPS, 'jpeg'))
            if i % (FPS * 10) == 0:
                print('%d/%d' % (i, n), flush=True)
        enc.stdin.close()
        os._exit(enc.wait())
    os._exit(0)  # headless Chrome can hang on close
