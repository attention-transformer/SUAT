# -*- coding: utf-8 -*-
"""Extract the experiment proposal DOCX (paragraphs + tables) to a UTF-8 text file."""
import sys
from docx import Document

SRC = r"C:\Users\ASUS\Documents\xwechat_files\wxid_6650406503912_8503\msg\file\2026-11\穿透性实验开题报告_磁转盘钢球少帧预测与方向捕获.docx"
DST = r"C:\Users\ASUS\Documents\deepseek-harness\default-workspace\docs\experiment_proposal.txt"

doc = Document(SRC)
out = []
for p in doc.paragraphs:
    t = (p.text or "").strip()
    if t:
        out.append(f"[{p.style.name}] {t}")
out.append("\n===== TABLES =====")
for i, table in enumerate(doc.tables):
    out.append(f"\n--- table {i} ---")
    for row in table.rows:
        out.append(" | ".join((c.text or "").replace("\n", " ").strip() for c in row.cells))

text = "\n".join(out)
with open(DST, "w", encoding="utf-8") as f:
    f.write(text)
print("chars:", len(text))
print("paragraphs:", len(doc.paragraphs), "tables:", len(doc.tables))
