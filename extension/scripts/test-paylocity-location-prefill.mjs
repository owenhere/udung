/**
 * Offline simulation: Paylocity location resolution using data/auto job JSON.
 */
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jobPath = path.join(
  root,
  "data/auto/job/queue/Jonathan_Richard_Lwowski-1786035995111-Palmer_s_Contracting_Group__PCG_.json"
);
const job = JSON.parse(readFileSync(jobPath, "utf8"));

const US_STATE_NAME_TO_ABBR = {
  texas: "TX", california: "CA", virginia: "VA",
};

function parseLocation(location) {
  const raw = (location || "").trim().replace(/\s+/g, " ");
  if (!raw) return { street: "", city: "", state: "", zip: "", country: "United States" };
  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 2) {
    const stateZip = parts[1].match(/^([A-Za-z]{2})\s*(\d{5}(?:-\d{4})?)?$/);
    if (stateZip) {
      return {
        street: "",
        city: parts[0],
        state: stateZip[1].toUpperCase(),
        zip: stateZip[2] || "",
        country: "United States",
      };
    }
  }
  return { street: raw, city: "", state: "", zip: "", country: "United States" };
}

function parseEmployerLocationLocal(location) {
  const cleaned = (location || "").replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const withAbbr = cleaned.match(/^(.+?),\s*([A-Za-z]{2})\s*$/);
  if (withAbbr) {
    return { city: withAbbr[1].trim(), state: withAbbr[2].toUpperCase(), country: "United States" };
  }
  return { city: cleaned, state: "", country: "United States" };
}

function workHistoryIndexFromFieldLocal(field) {
  const id = `${field.inputName || ""} ${field.key || ""}`;
  const m =
    id.match(/candidate-work-history-address-(\d+)/i) ||
    id.match(/work-history-address-(\d+)/i);
  return m ? Number(m[1]) : -1;
}

function isCityStateLocationString(value) {
  return /^[^,]+,\s*[A-Za-z]{2}(\s+\d{5}(?:-\d{4})?)?$/i.test(value.trim());
}

const personal = parseLocation(job.profile.info.location || "");
const buggyAddress1 = personal.street || job.profile.info.location || "";
const fixedAddress1 =
  personal.street && !isCityStateLocationString(personal.street) ? personal.street : "";

console.log("=== Personal (from profile.info.location) ===");
console.log("raw:", job.profile.info.location);
console.log("city:", personal.city, "| state:", personal.state, "| zip:", personal.zip || "(none)");
console.log("OLD buggy Address Line 1:", JSON.stringify(buggyAddress1));
console.log("FIXED Address Line 1:", JSON.stringify(fixedAddress1) || '(leave empty — no street in JSON)');
console.log("Available to Start: today MM/DD/YYYY");

console.log("\n=== Work History (from experience[i].location) ===");
const experience = job.profile.experience;
for (let i = 0; i < experience.length; i++) {
  const loc = parseEmployerLocationLocal(experience[i].location || "");
  const cityField = {
    label: "City",
    key: `paylocity-public-candidate-work-history-address-${i}-city`,
    inputName: `public-candidate-work-history-address-${i}-city`,
  };
  const stateField = {
    label: "State",
    key: `paylocity-public-candidate-work-history-address-${i}-us-state`,
    inputName: `public-candidate-work-history-address-${i}-us-state`,
  };
  console.log(
    `[${i}] ${experience[i].company}: "${experience[i].location}" → city=${loc.city}, state=${loc.state}` +
      ` | idx(city)=${workHistoryIndexFromFieldLocal(cityField)} idx(state)=${workHistoryIndexFromFieldLocal(stateField)}`
  );
}

// Assert expected values matching the user's broken HTML form
const expected = [
  { city: "Santa Monica", state: "CA" },
  { city: "San Antonio", state: "TX" },
  { city: "McLean", state: "VA" },
  { city: "San Antonio", state: "TX" },
];
let ok = true;
for (let i = 0; i < expected.length; i++) {
  const loc = parseEmployerLocationLocal(experience[i].location || "");
  if (loc.city !== expected[i].city || loc.state !== expected[i].state) {
    console.error("FAIL WH", i, loc, "expected", expected[i]);
    ok = false;
  }
}
if (personal.city !== "San Antonio" || personal.state !== "TX") {
  console.error("FAIL personal", personal);
  ok = false;
}
if (fixedAddress1 !== "") {
  console.error("FAIL address1 should be empty without street");
  ok = false;
}
if (isCityStateLocationString(buggyAddress1) !== true) {
  console.error("FAIL buggy address detection");
  ok = false;
}
console.log(ok ? "\nALL ASSERTIONS PASSED" : "\nASSERTIONS FAILED");
process.exit(ok ? 0 : 1);
