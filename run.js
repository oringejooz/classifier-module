import axios from "axios";
import dotenv from "dotenv";
import fs from "fs";

dotenv.config();

const HF_TOKEN = process.env.HF_TOKEN;
const HF_MODEL = "facebook/bart-large-mnli"; // Zero-shot model

async function classifyRepo() {
  // Step 1: Read input features.json
  const features = JSON.parse(fs.readFileSync("features.json", "utf-8"));

  const labels = ["node-ci", "python-ci", "docker-build", "java-maven-ci"];

  try {
    // Step 2: Send to Hugging Face
    const response = await axios.post(
      `https://api-inference.huggingface.co/models/${HF_MODEL}`,
      {
        inputs: `Repo description: ${features.description}\nDetected files: ${features.detectedFiles.join(", ")}`,
        parameters: { candidate_labels: labels }
      },
      { headers: { Authorization: `Bearer ${HF_TOKEN}` } }
    );

    // Step 3: Parse result
    const result = response.data;
    const topLabel = result.labels[0];

    console.log("\n=== Hugging Face Zero-Shot Classification ===");
    result.labels.forEach((label, i) =>
      console.log(`${label}: ${result.scores[i].toFixed(2)}`)
    );

    // Step 4: Generate values.json (parameter extraction)
    const values = {
      selected_template: topLabel,
      confidence: result.scores[0].toFixed(2),
      build_tool: features.detectedFiles.includes("package.json")
        ? "npm"
        : "unknown",
      test_command: "npm test",
      docker: features.detectedFiles.includes("Dockerfile")
    };

    fs.writeFileSync("values.json", JSON.stringify(values, null, 2));
    console.log("\n✅ Generated values.json successfully!");
  } catch (err) {
    console.error("❌ Error:", err.response?.data || err.message);
  }
}

classifyRepo();
