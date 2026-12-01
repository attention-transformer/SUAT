# -*- coding: utf-8 -*-
"""Estimate checkerboard grid size (squares) from the reference photo."""
import numpy as np
from PIL import Image

im = Image.open(r"C:\Users\ASUS\Documents\deepseek-harness\default-workspace\calib_data\checkerboard_reference.jpg").convert("L")
a = np.asarray(im, dtype=np.float32)
print("shape", a.shape)

# Threshold at midpoint of min/max
lo, hi = np.percentile(a, 2), np.percentile(a, 98)
thr = (lo + hi) / 2
bw = (a > thr).astype(np.uint8)
print("thr", thr, "white frac", bw.mean())

# Use central row/col profiles away from board edges:
h, w = bw.shape
# find board bounding box: largest connected-ish region of alternating pattern; use row/col sums
colsum = bw.mean(axis=0)
rowsum = bw.mean(axis=1)
xs = np.where(colsum > 0.25)[0]
ys = np.where(rowsum > 0.25)[0]
print("board x range", xs.min(), xs.max(), "y range", ys.min(), ys.max())

# take a horizontal line in middle of board, count transitions
y0 = int((ys.min() + ys.max()) / 2)
line = bw[y0, xs.min():xs.max()]
trans = np.where(np.diff(line) != 0)[0]
print("row", y0, "transitions", len(trans))
# run lengths of black/white
runs = []
start = 0
for t in list(trans) + [len(line) - 1]:
    runs.append(t - start)
    start = t
print("runs", runs[:30])

x0 = int((xs.min() + xs.max()) / 2)
col = bw[ys.min():ys.max(), x0]
trans2 = np.where(np.diff(col) != 0)[0]
print("col", x0, "transitions", len(trans2))
runs2 = []
start = 0
for t in list(trans2) + [len(col) - 1]:
    runs2.append(t - start)
    start = t
print("runs2", runs2[:30])
