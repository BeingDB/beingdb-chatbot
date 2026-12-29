// The benchmark's questions, with the hashes and id recorded in every run.
import { readFileSync } from "node:fs";
import path from "node:path";
import { datasetDir, root } from "../../../scripts/lib/server.mjs";
import { sha256Text } from "./provenance.mjs";

export const DEFAULT_QUESTIONS = path.join(datasetDir, "questions.json");

export function loadSuite(questionsPath = DEFAULT_QUESTIONS) {
  const file = path.resolve(questionsPath);
  const text = readFileSync(file, "utf8");
  const { suite, environmentFingerprint, items } = JSON.parse(text);
  return {
    id: suite ?? `custom:${path.basename(file)}`,
    file: path.relative(root, file),
    sha256: sha256Text(text),
    itemsSha256: sha256Text(JSON.stringify(items)),
    environmentFingerprint,
    items,
  };
}
