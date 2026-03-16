/**
 * JobRight job list fetcher — run in browser console.
 *
 * Company-exists check uses the app API: GET /api/applications/check?company=...
 * (see app/api/applications/check/route.ts). Response companyExists or companyExistsInStore
 * means skip that company.
 *
 * Filters:
 * - Company not already in DB (via check API above, or optional existingCompanies Set)
 * - originalUrl is not linkedin.com
 * - maxSalary between 80k–150k
 *
 * Usage:
 * 1. Run this script on your app's page (same origin) so the check API is called with your session.
 * 2. Set CONFIG: firstPosition, totalCount. Optionally set checkCompanyApiBase (defaults to current origin).
 * 3. Run: await runJobListFetch(window.JOBLIST_CONFIG);
 *
 * If you run on jobright.ai you cannot call your app (CORS); use existingCompanies Set instead.
 */

(function () {
  const JOBLIST_URL =
    "https://jobright.ai/swan/recommend/list/jobs?refresh=false&sortCondition=0&position={position}&count=10&syncRerank=false";
  const JOB_LINK_PREFIX = "https://jobright.ai/jobs/info/";
  const SALARY_MIN = 80000;
  const SALARY_MAX = 150000;

  function isLinkedInUrl(url) {
    if (!url || typeof url !== "string") return false;
    try {
      const u = new URL(url.trim());
      return u.hostname.toLowerCase().includes("linkedin.com");
    } catch {
      return false;
    }
  }

  function salaryInRange(maxSalary) {
    if (maxSalary == null || typeof maxSalary !== "number" || Number.isNaN(maxSalary))
      return true; // undefined/missing salary → include job, don't skip
    return maxSalary >= SALARY_MIN && maxSalary <= SALARY_MAX;
  }

  /** Calls app/api/applications/check/route.ts — GET ?company=... → companyExists | companyExistsInStore */
  async function checkCompanyExistsApi(baseUrl, companyName) {
    const base = (baseUrl || "").replace(/\/$/, "");
    const url = base
      ? `${base}/api/applications/check?company=${encodeURIComponent(companyName)}`
      : `/api/applications/check?company=${encodeURIComponent(companyName)}`;
    try {
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) return false;
      const data = await res.json();
      return !!(data.companyExists || data.companyExistsInStore);
    } catch {
      return false;
    }
  }

  function delayMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function fetchJobList(position) {
    const url = JOBLIST_URL.replace("{position}", String(position));
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) throw new Error("Job list request failed: " + res.status);
    const json = await res.json();
    if (!json.success || !json.result || !Array.isArray(json.result.jobList)) {
      throw new Error("Unexpected response: " + JSON.stringify(json).slice(0, 200));
    }
    return json.result.jobList;
  }

  async function runJobListFetch(config) {
    const defaultBase = "http://localhost:3000";
    const {
      firstPosition = 0,
      totalCount = 50,
      requestDelayMs = 2000,
      existingCompanies = null,
      checkCompanyApiBase = defaultBase,
    } = config;

    const existingSet =
      existingCompanies instanceof Set
        ? existingCompanies
        : Array.isArray(existingCompanies)
          ? new Set(existingCompanies.map((c) => String(c).trim().toLowerCase()))
          : null;

    const useCheckApi =
      checkCompanyApiBase !== undefined && checkCompanyApiBase !== null && String(checkCompanyApiBase).trim() !== "";

    const collected = [];
    const skipped = { company: 0, linkedin: 0, salary: 0, companyApi: 0 };
    let position = firstPosition;
    const totalToFetch = Math.max(0, totalCount);
    let fetched = 0;
    let requestIndex = 0;

    console.log("Starting fetch: firstPosition=" + firstPosition + ", totalCount=" + totalCount + ", requestDelayMs=" + requestDelayMs);
    if (existingSet) console.log("Using existingCompanies set, size=" + existingSet.size);
    if (useCheckApi) console.log("Using check API at " + checkCompanyApiBase);

    while (fetched < totalToFetch) {
      const list = await fetchJobList(position);
      if (!list.length) break;

      const skippedThisBatch = { company: 0, linkedin: 0, salary: 0, companyApi: 0 };
      let collectedThisBatch = 0;

      for (const item of list) {
        const companyName = item.companyResult?.companyName;
        const job = item.jobResult;
        if (!job?.jobId) continue;

        if (isLinkedInUrl(job.originalUrl)) {
          skipped.linkedin++;
          skippedThisBatch.linkedin++;
          continue;
        }
        if (!salaryInRange(job.maxSalary)) {
          skipped.salary++;
          skippedThisBatch.salary++;
          continue;
        }

        const companyNorm = (companyName || "").trim().toLowerCase();
        if (existingSet && companyNorm && existingSet.has(companyNorm)) {
          skipped.company++;
          skippedThisBatch.company++;
          continue;
        }
        if (useCheckApi && companyNorm) {
          const exists = await checkCompanyExistsApi(checkCompanyApiBase, companyName);
          if (exists) {
            skipped.companyApi++;
            skippedThisBatch.companyApi++;
            continue;
          }
        }

        collected.push({ jobId: job.jobId, companyName: companyName || "", title: job.jobTitle });
        collectedThisBatch++;
      }

      fetched += list.length;
      requestIndex++;
      console.log(
        "Request " + requestIndex + " done: position " + position + "-" + (position + list.length - 1) +
        ", jobs in batch=" + list.length +
        ", collected this batch=" + collectedThisBatch +
        ", total collected=" + collected.length +
        " | skipped: company=" + skippedThisBatch.company + ", companyApi=" + skippedThisBatch.companyApi + ", linkedin=" + skippedThisBatch.linkedin + ", salary=" + skippedThisBatch.salary
      );
      position += list.length;

      if (list.length < 10) break;
      if (fetched >= totalToFetch) break;

      if (requestDelayMs > 0) {
        console.log("Waiting " + requestDelayMs + "ms before next request...");
        await delayMs(requestDelayMs);
      }
    }

    const links = collected.map((o) => JOB_LINK_PREFIX + o.jobId);
    console.log("Done. Collected " + collected.length + " jobs. Skipped: company=" + skipped.company + ", companyApi=" + skipped.companyApi + ", linkedin=" + skipped.linkedin + ", salary=" + skipped.salary);
    console.log("Job links:", links);
    return { jobs: collected, links };
  }

  // --- CONFIG: firstPosition, totalCount; delay between joblist requests; company check API ---
  const CONFIG = {
    firstPosition: 0,
    totalCount: 50,
    requestDelayMs: 2000, // delay (ms) between each joblist request to jobright.ai (0 = no delay)
    checkCompanyApiBase: "http://localhost:3000",
    existingCompanies: null, // e.g. new Set(["Company A", "Company B"])
  };

  window.runJobListFetch = runJobListFetch;
  window.JOBLIST_CONFIG = CONFIG;

  console.log("Usage: runJobListFetch(CONFIG). Current CONFIG: firstPosition=" + CONFIG.firstPosition + ", totalCount=" + CONFIG.totalCount + ". Set CONFIG then runJobListFetch(window.JOBLIST_CONFIG);");
})();
