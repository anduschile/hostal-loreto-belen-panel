import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sections = ["tables", "sequences", "functions", "triggers", "constraints", "indexes", "columns", "policies", "relations", "menu_storage"];
const minimum = { tables:20, sequences:19, functions:8, triggers:3, constraints:63, indexes:46, columns:253, relations:39 };
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
const equal = (a,b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const validCount = n => Number.isSafeInteger(n) && n >= 0;
function unwrap(input) {
  if (Array.isArray(input) && input.length === 1) return unwrap(input[0]);
  if (input && Object.hasOwn(input,"manifest")) return input.manifest;
  return input;
}
export function compare(sourceInput, targetInput) {
  const source = unwrap(sourceInput), target = unwrap(targetInput), checks = [];
  const add = (name,ok) => checks.push({name,ok:!!ok});
  for (const [label,m] of [["origen",source],["destino",target]]) {
    for (const [section,n] of Object.entries(minimum)) add(label+" inventario "+section, Array.isArray(m?.[section]) && m[section].length >= n);
    add(label+" políticas", Array.isArray(m?.policies));
    add(label+" storage", !!m?.menu_storage?.bucket && validCount(m?.menu_storage?.objects) && typeof m?.menu_storage?.path_size_checksum === "string");
    add(label+" auth", validCount(m?.auth?.global_count) && validCount(m?.auth?.linked_count) && m.auth.linked_count>0 && m.auth.global_count>=m.auth.linked_count && m.auth.unlinked_members===0 && validCount(m.auth.active_superadmins) && m.auth.active_superadmins>=1 && /^[a-f0-9]{32}$/.test(m.auth.credential_checksum));
    add(label+" hashes filas", Array.isArray(m?.tables) && m.tables.every(t=>typeof t.name==="string" && validCount(t.rows) && /^[a-f0-9]{32}$/.test(t.row_hash)));
  }
  if (checks.some(c=>!c.ok)) return checks;
  for (const key of sections) add("igualdad "+key,equal(source[key],target[key]));
  for (const key of ["linked_count","active_superadmins","unlinked_members","credential_checksum"]) add("igualdad Auth "+key,equal(source.auth[key],target.auth[key]));
  add("destino sin identidades adicionales",target.auth.global_count===target.auth.linked_count);
  return checks;
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2);
  if (args.length!==2 || resolve(args[0])===resolve(args[1])) {
    console.error("Uso: node compare-manifests.mjs origen.json destino.json (archivos distintos)");
    process.exitCode=2;
  } else {
    try {
      const [a,b]=args.map(f=>JSON.parse(readFileSync(f,"utf8")));
      const checks=compare(a,b);
      for (const c of checks) console.log((c.ok?"OK":"FAIL")+" "+c.name);
      console.log("Resultado: "+checks.filter(c=>c.ok).length+"/"+checks.length);
      process.exitCode=checks.every(c=>c.ok)?0:1;
    } catch {
      console.error("No se pudieron leer o validar los manifiestos JSON.");
      process.exitCode=2;
    }
  }
}
