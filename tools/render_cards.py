#!/usr/bin/env python3
"""Render one idea per card as a 1280x720 PNG: an Arabic title and caption, then verbatim text blocks.

The Arabic caption is drawn right to left. The verbatim blocks are drawn in a monospaced font, wrapped, and the
font shrinks (15 -> 12) until the card fits 1280x720. If it still does not fit, the card is reported as too tall
so the content gets cut instead of silently spilling off the frame.
"""
import os
import textwrap

from PIL import Image, ImageDraw, ImageFont

W, H = 1280, 720
PAD = 40
BG = (16, 18, 22)
FG = (230, 236, 244)
DIM = (150, 162, 178)
ACCENT = (120, 200, 160)
WARN = (240, 180, 120)

AR_FONT = '/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf'
AR_BOLD = '/usr/share/fonts/truetype/noto/NotoSansArabic-Bold.ttf'
MONO = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf'
MONO_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf'


def font(path, size):
    try:
        return ImageFont.truetype(path, size)
    except OSError:
        return ImageFont.truetype(MONO if 'Mono' in path else '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', size)


def wrap_mono(text, chars):
    out = []
    for line in text.split('\n'):
        out.extend(textwrap.wrap(line, chars, drop_whitespace=False, break_long_words=True) or [''])
    return out


def wrap_ar(text, fnt, width):
    """Wrap Arabic by measuring: the words are laid out right to left, so width is what matters, not characters."""
    words = text.split()
    lines, cur = [], ''
    for w in words:
        trial = (cur + ' ' + w).strip()
        if fnt.getlength(trial) <= width or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def render_card(path, number, title_ar, caption_ar, blocks, note=None):
    """blocks: list of (label_ar, text, colour) where text is verbatim and is drawn monospaced."""
    for size, line_h in ((15, 21), (14, 19), (13, 18), (12, 17)):
        img = Image.new('RGB', (W, H), BG)
        d = ImageDraw.Draw(img)
        mono = font(MONO, size)
        chars = int((W - PAD * 2) / max(1.0, mono.getlength('M')))

        title_f = font(AR_BOLD, 30)
        cap_f = font(AR_FONT, 21)
        lab_f = font(AR_FONT, 17)
        small = font(MONO, 15)

        d.text((PAD, PAD - 6), 'video 4  /  card %02d' % number, font=font(MONO_BOLD, 15), fill=DIM)
        d.text((W - PAD, PAD - 12), title_ar, font=title_f, fill=FG, anchor='ra', direction='rtl')

        y = PAD + 46
        for line in wrap_ar(caption_ar, cap_f, W - PAD * 2):
            d.text((W - PAD, y), line, font=cap_f, fill=ACCENT, anchor='ra', direction='rtl')
            y += 30
        y += 6
        d.line([(PAD, y), (W - PAD, y)], fill=(60, 66, 76), width=1)
        y += 14

        too_tall = False
        for label, text, colour in blocks:
            if label:
                y += 4
                d.text((W - PAD, y), label, font=lab_f, fill=DIM, anchor='ra', direction='rtl')
                y += 24
            for line in wrap_mono(text, chars):
                if y + line_h > H - PAD - (26 if note else 0):
                    too_tall = True
                    break
                d.text((PAD, y), line, font=mono, fill=colour, direction='ltr')
                y += line_h
            if too_tall:
                break
            y += 8
        if note:
            d.text((PAD, H - PAD - 4), note, font=small, fill=WARN)
        if not too_tall:
            img.save(path)
            return path, size, y
    return None, None, y


if __name__ == '__main__':
    import sys
    print('import me, or run compose_video4.py')
