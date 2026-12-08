#!/usr/bin/env python3
"""Render captured step logs as PNG images, one per step, so the run can be looked at as pictures.

Input: a directory of files named step-01-*.txt, step-02-*.txt, ...
Output: next to each input, step-01-*.png with the same text, wrapped, on a dark terminal-style panel.

The text is rendered exactly as it was captured. Nothing is added to the body; the only added lines are the
header (file name and the time this image was rendered from that file).
"""
import os
import sys
import textwrap
from datetime import datetime, timezone

from PIL import Image, ImageDraw, ImageFont

FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf'
FONT_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf'
SIZE = 20
LINE = 28
PAD = 34
WIDTH_CHARS = 118


def render(src, dst):
    with open(src, encoding='utf-8') as f:
        body = f.read().rstrip('\n').split('\n')
    wrapped = []
    for line in body:
        wrapped.extend(textwrap.wrap(line, WIDTH_CHARS, subsequent_indent='    ',
                                     drop_whitespace=False, break_long_words=True) or [''])
    font = ImageFont.truetype(FONT, SIZE)
    bold = ImageFont.truetype(FONT_BOLD, SIZE)
    head = os.path.basename(src) + '   rendered ' + datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    width = int(font.getlength('M' * WIDTH_CHARS)) + PAD * 2
    height = PAD * 2 + LINE * (len(wrapped) + 2)
    img = Image.new('RGB', (width, height), (18, 20, 24))
    d = ImageDraw.Draw(img)
    d.text((PAD, PAD), head, font=bold, fill=(120, 200, 160))
    y = PAD + LINE * 2
    for line in wrapped:
        d.text((PAD, y), line, font=font, fill=(226, 228, 232))
        y += LINE
    img.save(dst)
    return dst, len(wrapped)


def main(argv):
    directory = argv[1] if len(argv) > 1 else '.'
    made = []
    for name in sorted(os.listdir(directory)):
        if name.startswith('step-') and name.endswith('.txt'):
            src = os.path.join(directory, name)
            dst = src[:-4] + '.png'
            made.append(render(src, dst))
    for dst, lines in made:
        print('%s  (%d lines)' % (dst, lines))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
