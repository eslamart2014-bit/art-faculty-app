import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const STATIC_DIR = path.join(process.cwd(), ".next", "static");

function walk(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walk(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      results.push(fullPath);
    }
  }
  return results;
}

// Syntax that crashes older Vivo / Huawei / Oppo Android System WebViews (Chrome 55–88):
// - Logical assignment: ??=, ||=, &&= (Chrome 85+)
// - Optional catch binding: catch { (Chrome 66+)
// - Nullish coalescing / optional chaining (Chrome 80+)
// - Object rest/spread: {...obj} (Chrome 60+ — Vivo Android 8.0 ships Chrome 58)
const MODERN_SYNTAX_RE = /\|\|=|&&=|\?\?=|catch\s*\{|\?\.\[|\?\.\(|\?\?(?!=)|[,{]\s*\.\.\.[a-zA-Z_$]/;

let scanned = 0;
let downleveled = 0;

for (const filePath of walk(STATIC_DIR)) {
  scanned++;
  const source = fs.readFileSync(filePath, "utf8");
  if (!MODERN_SYNTAX_RE.test(source)) continue;

  const result = ts.transpileModule(source, {
    fileName: path.basename(filePath),
    compilerOptions: {
      allowJs: true,
      target: ts.ScriptTarget.ES2017,
      module: ts.ModuleKind.ESNext,
      removeComments: false,
      sourceMap: false,
    },
  });

  if (result.outputText && result.outputText.length > 0) {
    fs.writeFileSync(filePath, result.outputText, "utf8");
    downleveled++;
  }
}

console.log(
  `[downlevel-chunks] Scanned ${scanned} client JS chunks; downleveled ${downleveled} chunk(s) to ES2017 for Vivo/Huawei/legacy WebView compatibility.`
);
