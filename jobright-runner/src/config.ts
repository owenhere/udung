import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

export const config = {
  port: Number.parseInt(process.env.PORT || "3847", 10) || 3847,
  mindungBaseUrl: (process.env.MINDUNG_BASE_URL || "http://localhost:3000").replace(
    /\/$/,
    ""
  ),
  mindungUserEmail: (process.env.MINDUNG_USER_EMAIL || "").trim().toLowerCase(),
  runnerSecret: (process.env.JOBRIGHT_RUNNER_SECRET || "").trim(),
  workerHeadless: process.env.WORKER_HEADLESS !== "false",
  sessionsDir: path.join(__dirname, "..", "data", "sessions"),
  dataDir: path.join(__dirname, "..", "data"),
};

export function assertConfig() {
  if (!config.runnerSecret) {
    throw new Error("JOBRIGHT_RUNNER_SECRET is required in jobright-runner/.env");
  }
  if (!config.mindungUserEmail) {
    throw new Error("MINDUNG_USER_EMAIL is required in jobright-runner/.env");
  }
}
