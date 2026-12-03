"""Makes the brighter stars in the starfield background slightly larger.

The original three-globe night-sky.png is 4096 px wide, so on a normal
screen it is shrunk ~3x and most stars become sub-pixel. This adds a
small soft halo to the brighter stars only (faint dust is untouched).

One-off helper (needs Pillow); the result is committed.
Usage: python3 tools/enlarge-stars.py <original.png> <output.png>
"""
import sys
from PIL import Image, ImageChops, ImageFilter

BRIGHT_THRESHOLD = 70  # 0-255; only stars brighter than this grow
HALO_SIZE = 5          # max-filter size in px (odd number)
HALO_BLUR = 1.5        # soften the grown star
HALO_STRENGTH = 0.6    # 0-1; lower = subtler

src, dst = sys.argv[1], sys.argv[2]
im = Image.open(src).convert('RGB')
mask = im.convert('L').point(lambda v: 255 if v > BRIGHT_THRESHOLD else 0)
bright = Image.composite(im, Image.new('RGB', im.size), mask)
halo = (bright.filter(ImageFilter.MaxFilter(HALO_SIZE))
        .filter(ImageFilter.GaussianBlur(HALO_BLUR))
        .point(lambda v: int(v * HALO_STRENGTH)))
ImageChops.lighter(im, halo).save(dst, optimize=True)
