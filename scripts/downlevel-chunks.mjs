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

// Syntax that crashes older Huawei Android System WebView (Chrome 65–88):
// - Logical assignment: ??=, ||=, &&= (Chrome 85+)
// - Optional catch binding: catch { (Chrome 66+)
// - Nullish coalescing / optional chaining in pre-compiled vendor code (Chrome 80+)
const MODERN_SYNTAX_RE = /\|\|=|&&=|\?\?=|catch\s*\{|\?\.\[|\?\.\(|\?\?(?!=)/;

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
      target: ts.ScriptTarget.ES2018,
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
  `[downlevel-chunks] Scanned ${scanned} client JS chunks; downleveled ${downleveled} chunk(s) to ES2018 for Huawei/legacy WebView compatibility.`
);
