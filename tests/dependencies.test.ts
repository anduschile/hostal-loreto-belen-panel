// SEG-02 / H-02: humo de las dependencias actualizadas (sin red ni base de datos; datos ficticios).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { z } from "zod";

const require = createRequire(import.meta.url);

test("exceljs: genera y relee un libro con formato condicional (usa uuid.v4 del override)", async () => {
    const ExcelJS = require("exceljs");
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("prueba");
    ws.addRow(["a", 1]);
    ws.addRow(["b", 5]);
    ws.addConditionalFormatting({
        ref: "B1:B2",
        rules: [{ type: "dataBar", gradient: true, cfvo: [{ type: "min" }, { type: "max" }], color: { argb: "FF638EC6" } }],
    });
    const buf: ArrayBuffer = await wb.xlsx.writeBuffer();
    assert.ok(buf.byteLength > 1000);
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(buf);
    assert.equal(wb2.getWorksheet("prueba").rowCount, 2);
});

test("uuid: la versión resuelta no es la vulnerable (>= 11.1.1) y v4 sigue funcionando", () => {
    const pkg = require("uuid/package.json") as { version: string };
    const [maj, min, pat] = pkg.version.split(".").map(Number);
    assert.ok(maj > 11 || (maj === 11 && (min > 1 || (min === 1 && pat >= 1))), `uuid ${pkg.version}`);
    const { v4 } = require("uuid");
    assert.match(v4(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("zod: una colección sobredimensionada se rechaza sin agotar memoria", () => {
    const schema = z.object({ items: z.array(z.string().max(10)).max(5) });
    const t0 = Date.now();
    const r = schema.safeParse({ items: new Array(200_000).fill("x") });
    assert.equal(r.success, false);
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(schema.safeParse({ items: ["a", "b"] }).success, true);
});

test("@react-pdf/renderer: renderiza un PDF mínimo", async () => {
    const React = require("react");
    const { Document, Page, Text, renderToBuffer } = require("@react-pdf/renderer");
    const doc = React.createElement(Document, null, React.createElement(Page, null, React.createElement(Text, null, "Prueba ficticia")));
    const buf: Buffer = await renderToBuffer(doc);
    assert.equal(buf.subarray(0, 5).toString(), "%PDF-");
});
