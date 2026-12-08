import { MongoClient } from "mongodb";

const options = {};

let clientPromise: Promise<MongoClient> | null = null;

declare global {
  // eslint-disable-next-line no-var
  var _mongoClientPromise: Promise<MongoClient> | undefined;
}

function getClientPromise(): Promise<MongoClient> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('Invalid/Missing environment variable: "MONGODB_URI"');
  }
  if (process.env.NODE_ENV === "development" && global._mongoClientPromise) {
    return global._mongoClientPromise;
  }
  const promise = new MongoClient(uri, options).connect();
  if (process.env.NODE_ENV === "development") {
    global._mongoClientPromise = promise;
  }
  return promise;
}

export async function getDb() {
  if (!clientPromise) {
    clientPromise = getClientPromise();
  }
  const client = await clientPromise;
  return client.db();
}

export const collections = {
  profiles: "profiles",
  profileRoles: "profile_roles",
  prompts: "prompts",
  templates: "templates",
  users: "users",
  applications: "applications",
  interviews: "interviews",
  unavailableBlocks: "unavailable_blocks",
  extensionQaJobs: "extension_qa_jobs",
  answerBank: "extension_answer_bank",
} as const;
