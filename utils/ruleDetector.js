// utils/ruleDetector.js
export function runRuleDetector(features = {}) {
  // Designed to understand both "GitHub-style" detector payloads (like your uploaded file)
  // and simpler features.json shapes.
  const candidates = [];
  const detectedFiles = (features.detectedFiles || []).map(f => f.toLowerCase());
  // support alternate nested structure (your uploaded file uses composition/build_and_dependency)
  const comp = features.composition || {};
  const buildDep = features.build_and_dependency || {};
  const languages = comp.languages || features.languages || {};
  const dominant = comp.dominant_language || features.dominant_language || Object.keys(languages)[0] || "";

  const push = (label, conf, reason) => candidates.push({ label, confidence: conf, reason });

  // Strong file-based heuristics
  const lowerFiles = new Set(detectedFiles.concat(Object.keys(features.file_types_count || {}).map(k => k.toLowerCase())));
  if (lowerFiles.has("package.json") || (buildDep.package_managers && buildDep.package_managers.includes("package.json"))) push("node", 0.98, "package.json present");
  if (lowerFiles.has("requirements.txt") || (buildDep.package_managers && buildDep.package_managers.includes("requirements.txt"))) push("python", 0.98, "requirements.txt present");
  if (lowerFiles.has("pom.xml") || lowerFiles.has("build.gradle")) push("java", 0.97, "maven/gradle descriptors found");
  if (lowerFiles.has("go.mod")) push("go", 0.95, "go.mod found");
  if ((features.containerization_and_deployment && features.containerization_and_deployment.has_dockerfile) || lowerFiles.has("dockerfile")) push("docker", 0.9, "Dockerfile present");

  // Framework hints
  const frameworks = (buildDep.frameworks || features.frameworks || []).map(s => (""+s).toLowerCase());
  if (frameworks.includes("flask") || features.frameworks?.includes("Flask")) push("python", 0.9, "Flask framework detected");
  if (frameworks.includes("express")) push("node", 0.9, "Express detected");

  // language stats fallback
  if (dominant) {
    const d = dominant.toLowerCase();
    if (d.includes("python")) push("python", 0.6, `dominant language ${dominant}`);
    if (d.includes("javascript") || d.includes("html") || d.includes("typescript")) push("node", 0.6, `dominant ${dominant}`);
    if (d.includes("java")) push("java", 0.6, `dominant ${dominant}`);
  }

  // monorepo heuristics
  const filesText = (features.detectedFiles || []).join(", ").toLowerCase();
  if (filesText.includes("packages/") || filesText.includes("services/") || (features.composition && features.composition.total_files > 200)) push("monorepo", 0.7, "monorepo-like structure");

  if (!candidates.length) push("generic", 0.3, "no strong rule match");

  // short summary used by HF
  const summary = [
    features.metadata?.description || features.description || "",
    "Top languages: " + JSON.stringify(languages).slice(0,400),
    "Files: " + ((features.detectedFiles && features.detectedFiles.slice(0,30).join(", ")) || Object.keys(features.file_types_count || {}).slice(0,30).join(", "))
  ].join("\n");

  candidates.sort((a,b) => b.confidence - a.confidence);
  return { candidates, summary, detectedFiles, languages };
}
