"""Escriptor de PDF mínim, sense dependències: text Helvetica (WinAnsi), línies, rectangles i salt de pàgina.

N'hi ha prou per a un informe mèdic de text i taules, i funciona igual a Windows, macOS i Linux.
"""
import zlib

A4 = (595.28, 841.89)
MARGIN = 50
INK = (0.141, 0.275, 0.427)      # blau fosc de la marca
MUTED = (0.38, 0.43, 0.5)
LINE = (0.82, 0.86, 0.91)
FILL = (0.93, 0.95, 0.98)

_WIDTHS = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]
_BASE = str.maketrans("àáèéíïòóúüçÀÁÈÉÍÏÒÓÚÜÇñÑ’‘·«»–—", "aaeeiioouucAAEEIIOOUUCnN''.\"\"--")


def text_width(text, size, bold=False):
    total = 0
    for char in text.translate(_BASE):
        code = ord(char)
        total += _WIDTHS[code - 32] if 32 <= code <= 126 else 556
    return total * size / 1000 * (1.05 if bold else 1)


def wrap(text, size, width, bold=False):
    lines = []
    for paragraph in str(text).split("\n"):
        current = ""
        for word in paragraph.split(" "):
            candidate = f"{current} {word}" if current else word
            if current and text_width(candidate, size, bold) > width:
                lines.append(current)
                current = word
            else:
                current = candidate
        lines.append(current)
    return lines


def _escape(text):
    raw = str(text).replace("≤", "<=").replace("≥", ">=").encode("cp1252", errors="replace")
    return raw.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")


class Document:
    """Pàgines A4 amb un cursor vertical. ``header`` i ``footer`` reben (doc, número, total)."""

    def __init__(self, title, header=None, footer=None):
        self.title = title
        self.header = header
        self.footer = footer
        self.pages = []
        self.width, self.height = A4
        self.content_width = self.width - 2 * MARGIN
        self.new_page()

    # --- primitives -------------------------------------------------------------------------
    def new_page(self):
        self.pages.append([])
        self.y = self.height - MARGIN
        if self.header:
            self.header(self)

    def _ops(self):
        return self.pages[-1]

    def color(self, rgb, stroke=False):
        self._ops().append(b"%.3f %.3f %.3f %s" % (*rgb, b"RG" if stroke else b"rg"))

    def text(self, x, y, value, size=10, bold=False, rgb=INK):
        self.color(rgb)
        self._ops().append(b"BT /%s %.1f Tf %.2f %.2f Td (%s) Tj ET" % (
            b"F2" if bold else b"F1", size, x, y, _escape(value)))

    def line(self, x1, y1, x2, y2, rgb=LINE, width=0.8):
        self.color(rgb, stroke=True)
        self._ops().append(b"%.2f w %.2f %.2f m %.2f %.2f l S" % (width, x1, y1, x2, y2))

    def rect(self, x, y, w, h, rgb=FILL):
        self.color(rgb)
        self._ops().append(b"%.2f %.2f %.2f %.2f re f" % (x, y, w, h))

    # --- flux ---------------------------------------------------------------------------------
    def need(self, height):
        if self.y - height < MARGIN + 30:
            self.new_page()

    def space(self, amount=8):
        self.y -= amount

    def paragraph(self, value, size=10, bold=False, rgb=INK, indent=0, leading=1.35):
        for line in wrap(value, size, self.content_width - indent, bold):
            self.need(size * leading)
            self.y -= size * leading
            self.text(MARGIN + indent, self.y, line, size, bold, rgb)

    def heading(self, value, size=12):
        self.need(size * 3)
        self.space(10)
        self.paragraph(value, size, bold=True)
        self.space(3)
        self.line(MARGIN, self.y, self.width - MARGIN, self.y)
        self.space(4)

    def fields(self, pairs, label_width=150, size=9.5):
        for label, value in pairs:
            lines = wrap(value, size, self.content_width - label_width)
            self.need(size * 1.4 * len(lines))
            self.y -= size * 1.4
            self.text(MARGIN, self.y, label, size, bold=True, rgb=MUTED)
            for index, line in enumerate(lines):
                if index:
                    self.y -= size * 1.4
                self.text(MARGIN + label_width, self.y, line, size)

    def table(self, headers, rows, widths, size=8.5, align=None):
        """Taula senzilla. ``widths`` en proporcions; ``align`` 'l' o 'c' per columna."""
        total = sum(widths)
        cols = [w * self.content_width / total for w in widths]
        align = align or ["l"] + ["c"] * (len(headers) - 1)
        row_h = size * 1.9

        def draw(cells, bold, fill):
            self.need(row_h)
            self.y -= row_h
            if fill:
                self.rect(MARGIN, self.y, self.content_width, row_h, fill)
            x = MARGIN
            for cell, width, how in zip(cells, cols, align):
                value = str(cell)
                while value and text_width(value, size, bold) > width - 6:
                    value = value[:-2] + "…" if len(value) > 2 else value[:-1]
                offset = 3 if how == "l" else (width - text_width(value, size, bold)) / 2
                self.text(x + offset, self.y + row_h * 0.32, value, size, bold)
                x += width
            self.line(MARGIN, self.y, self.width - MARGIN, self.y, width=0.5)

        draw(headers, True, FILL)
        for index, row in enumerate(rows):
            if self.y - row_h < MARGIN + 30:
                self.new_page()
                draw(headers, True, FILL)
            draw(row, False, (0.975, 0.98, 0.99) if index % 2 else None)

    # --- sortida -------------------------------------------------------------------------------
    def render(self):
        total = len(self.pages)
        if self.footer:
            for number in range(total):
                self.pages_index = number
                saved = self.pages[number]
                self.pages.append(saved)  # el peu escriu a la pàgina activa (l'última)
                self.footer(self, number + 1, total)
                self.pages.pop()
        objects = []

        def add(body):
            objects.append(body)
            return len(objects)

        catalog = add(None)
        pages_id = add(None)
        regular = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
        bold = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
        kids = []
        for ops in self.pages:
            stream = zlib.compress(b"\n".join(ops))
            content = add(b"<< /Length %d /Filter /FlateDecode >>\nstream\n%s\nendstream" % (len(stream), stream))
            kids.append(add(b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %.2f %.2f] /Contents %d 0 R "
                            b"/Resources << /Font << /F1 %d 0 R /F2 %d 0 R >> >> >>" % (
                                pages_id, self.width, self.height, content, regular, bold)))
        objects[catalog - 1] = b"<< /Type /Catalog /Pages %d 0 R >>" % pages_id
        objects[pages_id - 1] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (
            b" ".join(b"%d 0 R" % kid for kid in kids), len(kids))
        info = add(b"<< /Title (%s) /Producer (%s) >>" % (_escape(self.title), _escape("Avança’t")))

        out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = []
        for number, body in enumerate(objects, start=1):
            offsets.append(len(out))
            out += b"%d 0 obj\n%s\nendobj\n" % (number, body)
        xref = len(out)
        out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
        for offset in offsets:
            out += b"%010d 00000 n \n" % offset
        out += b"trailer\n<< /Size %d /Root %d 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
            len(objects) + 1, catalog, info, xref)
        return bytes(out)
