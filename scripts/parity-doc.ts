// Writes the table of src/web/inventory.ts into docs/parity.md: node --import tsx scripts/parity-doc.ts
import { readFileSync, writeFileSync } from "node:fs";
import { inventoryTable, tableEnd, tableStart } from "../src/web/inventory.ts";

const file = "docs/parity.md";
const text = readFileSync(file, "utf8");
const [from, to] = [text.indexOf(tableStart), text.indexOf(tableEnd)];
if (from < 0 || to < from) throw new Error("docs/parity.md lost the marks of the inventory");
writeFileSync(file, text.slice(0, from + tableStart.length) + "\n\n" + inventoryTable() + "\n\n" + text.slice(to));
