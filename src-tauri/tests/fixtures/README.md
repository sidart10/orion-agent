# Test fixtures

Deterministic assets consumed by integration test binaries under `src-tauri/tests/`.

## `recall_benchmark/`

Corpus + query set for `memory_recall_bench` (IMPL-009 recall bench). See the
individual JSON files for provenance.

## `tiny_1page.pdf`

A ~600-byte, single-page, text-only PDF used by the `memory_pdf_rasterizer`
integration test (ISS-20260418-003). Uses the 14-built-in Helvetica font (no
embedded font data). The page contains a single line — `Hello Orion PDF -
ISS-20260418-003` — in 24pt at `(72, 720)` in the 612 × 792 (Letter) media box.

### Regenerating

```bash
python3 - <<'PY'
from pathlib import Path
out = Path('src-tauri/tests/fixtures/tiny_1page.pdf')

def obj(n, body): return f"{n} 0 obj\n{body}\nendobj\n"

content = ("BT\n/F1 24 Tf\n72 720 Td\n(Hello Orion PDF - ISS-20260418-003) Tj\nET")
stream_obj = obj(4, f"<< /Length {len(content)} >>\nstream\n{content}\nendstream")

objects = [
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>"),
    obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    obj(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
           "/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
    stream_obj,
    obj(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
]

body = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"
offsets = []
for o in objects:
    offsets.append(len(body)); body += o.encode('ascii')

xref_off = len(body)
xref = f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n"
for off in offsets: xref += f"{off:010d} 00000 n \n"
trailer = (f"trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\n"
           f"startxref\n{xref_off}\n%%EOF\n")
out.write_bytes(body + xref.encode('ascii') + trailer.encode('ascii'))
PY
```

Size ceiling: <10 KB. Keep the fixture deterministic (no timestamp, no randomness)
so git diffs stay clean across regeneration.
