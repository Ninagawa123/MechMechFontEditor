"""Bundle src/ and vendor/ into one self-contained file: index.html (repository root).

Run from anywhere:  python3 tools/build.py
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")


def main():
    html = open(os.path.join(SRC, "app.html"), encoding="utf-8").read()

    def inline(m):
        path = os.path.normpath(os.path.join(SRC, m.group(1)))
        code = open(path, encoding="utf-8").read().replace("</script", "<\\/script")
        return f"<script>/* {os.path.basename(path)} */\n{code}\n</script>"

    out = re.sub(r'<script src="([^"]+)"></script>', inline, html)
    dst = os.path.join(ROOT, "index.html")
    open(dst, "w", encoding="utf-8").write(out)
    print("wrote", dst, f"{len(out) // 1024} KB")


if __name__ == "__main__":
    main()
