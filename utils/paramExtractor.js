// utils/adaptiveExtractor.js
import axios from "axios";
import dotenv from "dotenv";
dotenv.config({ path: "./hf-token.env" });
dotenv.config();

const HF_TOKEN = process.env.HF_TOKEN;
const MISTRAL = "mistralai/Mistral-7B-Instruct-v0.3";

/**
 * deterministicFallback(features, chosenTemplates)
 * returns a values.json-like object following your schema
 */
function deterministicFallback(features, chosenTemplates=[]) {
  // defaults
  const langs = (features.composition && features.composition.languages) || features.languages || {};
  const dominant = (features.composition && features.composition.dominant_language) || Object.keys(langs)[0] || "";
  const detectedFiles = (features.detectedFiles || []).map(f => f.toLowerCase());
  const hasDocker = (features.containerization_and_deployment && features.containerization_and_deployment.has_dockerfile) || detectedFiles.includes("dockerfile") || false;

  const out = {
    project_type: "generic",
    language: dominant ? dominant.toLowerCase().split(" ")[0] : "unknown",
    package_manager: null,
    node_version: "18.x",
    lint_command: "",
    test_command: "",
    build_command: "",
    artifact_path: "",
    matrix: {},
    caching: {},
    secrets_required: [],
    deployment: { enabled: false, provider: "", config_file: "", mode: "" },
    container: { enabled: false, image: "", registry: "", platforms: ["linux/amd64"], cache: false, tags: [], provenance: false, sbom: false, sign: false },
    triggers: { branches: ["main"], push: true, pull_request: true, release_on_tag: true },
    paths_filters: {}
  };

  // Node
  if (chosenTemplates.includes("node") || dominant.toLowerCase().includes("javascript") || detectedFiles.includes("package.json")) {
    out.project_type = "node";
    out.language = "js";
    out.package_manager = "npm";
    out.node_version = "18.x";
    out.lint_command = "npm run lint";
    out.test_command = "npm test -- --coverage";
    out.build_command = "npm run build";
    out.artifact_path = "dist/";
    out.matrix = { node_versions: ["16.x","18.x","20.x"] };
    out.caching = { paths: ["~/.npm"], key: "npm-cache-${{ hashFiles('**/package-lock.json') }}" };
    out.secrets_required = ["NPM_TOKEN"];
    out.paths_filters.frontend = ["src/**","package.json","package-lock.json"];
  }

  // Python
  if (chosenTemplates.includes("python") || dominant.toLowerCase().includes("python") || detectedFiles.includes("requirements.txt")) {
    out.project_type = "node"; // default then override below - we'll set python below to ensure exact match
    out.project_type = "python";
    out.language = "py";
    out.package_manager = "pip";
    out.node_version = undefined;
    out.lint_command = "flake8 .";
    out.test_command = detectedFiles.includes("pytest.ini") ? "pytest --maxfail=1 --disable-warnings -q" : "python -m unittest";
    out.build_command = "python -m build || python setup.py sdist";
    out.artifact_path = "dist/";
    out.matrix = { python_versions: ["3.8","3.9","3.10","3.11"] };
    out.caching = { paths: ["~/.cache/pip"], key: "pip-cache-${{ hashFiles('**/requirements.txt') }}" };
    out.secrets_required = ["PYPI_TOKEN"];
    out.paths_filters = { backend: ["**/*.py", "requirements.txt"] , docker: ["Dockerfile", ".dockerignore"] };
  }

  // Docker
  if (hasDocker) {
    out.container.enabled = true;
    out.container.image = "ghcr.io/OWNER/REPO";
    out.container.registry = "ghcr.io";
    out.container.cache = true;
    out.container.tags = ["latest","sha"];
    out.container.provenance = true;
    out.container.sbom = true;
    out.secrets_required.push("DOCKER_REGISTRY_TOKEN");
  }

  // Deployment hint (vercel detection)
  if ((features.containerization_and_deployment && features.containerization_and_deployment.has_dockerfile && features.metadata?.default_branch) && features.composition?.languages?.HTML) {
    out.deployment.enabled = true;
    out.deployment.provider = "vercel";
    out.deployment.config_file = "vercel.json";
    out.deployment.mode = "cli";
    out.secrets_required.push("VERCEL_TOKEN");
  }

  // final normalization: ensure keys match the required schema
  if (!out.matrix) out.matrix = {};
  if (!out.caching) out.caching = {};
  if (!out.paths_filters) out.paths_filters = {};
  return out;
}

/**
 * adaptiveExtract(features, mergedSuggestion)
 * - Tries to generate full values.json via Mistral instruct; if fails or partial, merges into deterministic fallback
 */
export async function adaptiveExtract(features, mergedSuggestion={}) {
  if (!HF_TOKEN) {
    console.warn("HF token missing; using deterministic fallback.");
    return deterministicFallback(features, mergedSuggestion.chosen || []);
  }

  // prepare a strict prompt instructing JSON-only response with required keys
  const prompt = `
You are a CI/CD config assistant. Given repository metadata and classifier hints, return ONLY valid JSON with these keys:
project_type, language, package_manager, node_version, lint_command, test_command, build_command, artifact_path,
matrix, caching, secrets_required, deployment, container, triggers, paths_filters.

Repository features:
${JSON.stringify(features, null, 2)}

Classifier hints:
${JSON.stringify(mergedSuggestion, null, 2)}

Rules: make conservative defaults; for multi-stack use project_type:"multi-stack" and include minimal services array. Return JSON only.
`;

  try {
    const resp = await axios.post(
      `https://api-inference.huggingface.co/models/${MISTRAL}`,
      { inputs: prompt, parameters: { max_new_tokens: 600, temperature: 0.2 } },
      { headers: { Authorization: `Bearer ${HF_TOKEN}` }, timeout: 120000 }
    );
    // parse response text robustly
    let outputText = "";
    if (resp.data?.generated_text) outputText = resp.data.generated_text;
    else if (Array.isArray(resp.data) && resp.data[0]?.generated_text) outputText = resp.data[0].generated_text;
    else outputText = typeof resp.data === "string" ? resp.data : JSON.stringify(resp.data);

    const jsonMatch = outputText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("LLM did not return JSON");
    const parsed = JSON.parse(jsonMatch[0]);

    // validate: ensure required top-level keys exist, else fallback-merge
    const required = ["project_type","language","test_command"];
    const ok = required.every(k => parsed[k] !== undefined && parsed[k] !== null && parsed[k] !== "");
    if (!ok) {
      const fallback = deterministicFallback(features, mergedSuggestion.chosen || []);
      const merged = { ...fallback, ...parsed }; // LLM fields override fallback if present
      return merged;
    }

    // normalize: ensure all fields present (fill with fallback defaults)
    const fallback = deterministicFallback(features, mergedSuggestion.chosen || []);
    const merged = { ...fallback, ...parsed };
    return merged;
  } catch (err) {
    console.warn("Adaptive extraction failed:", err.response?.data || err.message);
    return deterministicFallback(features, mergedSuggestion.chosen || []);
  }
}
