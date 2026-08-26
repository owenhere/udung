import "dotenv/config";
import { MongoClient } from "mongodb";
import { readFileSync } from "fs";
import { resolve } from "path";

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error("No MONGODB_URI");
    process.exit(1);
  }
  const html = readFileSync(resolve("scripts/resume-template-modern.html"), "utf8");
  const client = new MongoClient(uri);
  await client.connect();
  const col = client.db().collection("templates");
  const now = new Date();
  const res = await col.updateMany({}, { $set: { template: html, updatedAt: now } });
  console.log("matched", res.matchedCount, "modified", res.modifiedCount);
  if (res.matchedCount === 0) {
    await col.insertOne({
      name: "Modern Resume",
      template: html,
      createdAt: now,
      updatedAt: now,
    });
    console.log("inserted Modern Resume");
  }
  await client.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
