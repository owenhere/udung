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
 * - originalUrl is not personio.de / personio.com (Germany/EU ATS)
 * - maxSalary between 80k–150k
 * - jobResult.recommendationTags does not include any tag containing "Security Clearance"
 * - if CONFIG.requiredSkills is set, jobResult.jdCoreSkills must contain at least one matching skill (case-insensitive)
 *
 * Usage:
 * 1. Run this script on your app's page (same origin) so the check API is called with your session.
 * 2. Set CONFIG: firstPosition, totalCount. Optionally set checkCompanyApiBase (defaults to current origin).
 * 3. Run: await runJobListFetch(window.JOBLIST_CONFIG);
 *
 * If you run on jobright.ai you cannot call your app (CORS); use existingCompanies Set instead.
 *
 * On HTTP 403 / 429 / 503 (or transient network errors), the script waits rateLimitWaitMs and
 * retries up to maxRateLimitRetries times per page request instead of stopping with no output.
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

  function isPersonioUrl(url) {
    if (!url || typeof url !== "string") return false;
    return /personio\.(de|com)\b/i.test(url.trim());
  }

  function salaryInRange(maxSalary) {
    if (maxSalary == null || typeof maxSalary !== "number" || Number.isNaN(maxSalary))
      return true; // undefined/missing salary → include job, don't skip
    return maxSalary >= SALARY_MIN && maxSalary <= SALARY_MAX;
  }

  function hasSecurityClearanceTag(recommendationTags) {
    if (!Array.isArray(recommendationTags)) return false;
    const needle = "Security Clearance";
    return recommendationTags.some(
      (t) => t != null && String(t).includes(needle)
    );
  }

  /** If requiredSkills is empty/null, returns true. Otherwise true only if job.jdCoreSkills contains at least one skill matching (case-insensitive substring) any required skill. */
  function hasRequiredSkills(job, requiredSkills) {
    if (!requiredSkills || requiredSkills.length === 0) return true;
    const jdSkills = Array.isArray(job?.jdCoreSkills) ? job.jdCoreSkills : [];
    const jobSkillStrs = jdSkills
      .map((s) => (s && s.skill != null ? String(s.skill).trim().toLowerCase() : ""))
      .filter(Boolean);
    const required = requiredSkills.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
    if (required.length === 0) return true;
    return jobSkillStrs.some((js) => required.some((r) => js.includes(r) || r.includes(js)));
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

  const RATE_LIMIT_HTTP = new Set([403, 429, 503]);

  async function fetchJobList(position, fetchOptions) {
    const {
      rateLimitWaitMs = 60000,
      maxRateLimitRetries = 20,
    } = fetchOptions || {};
    const maxAttempts = Math.max(1, 1 + maxRateLimitRetries);
    const url = JOBLIST_URL.replace("{position}", String(position));

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let res;
      try {
        res = await fetch(url, { credentials: "include" });
      } catch (netErr) {
        const canRetry = attempt < maxAttempts;
        if (canRetry) {
          console.warn(
            "Job list fetch network error: " +
              (netErr && netErr.message ? netErr.message : String(netErr)) +
              " (" +
              attempt +
              "/" +
              maxAttempts +
              "). Waiting " +
              rateLimitWaitMs +
              "ms before retry..."
          );
          await delayMs(rateLimitWaitMs);
          continue;
        }
        throw netErr;
      }

      if (!res.ok) {
        const canRetry = RATE_LIMIT_HTTP.has(res.status) && attempt < maxAttempts;
        if (canRetry) {
          console.warn(
            "Job list request returned HTTP " +
              res.status +
              " (" +
              attempt +
              "/" +
              maxAttempts +
              "). Waiting " +
              rateLimitWaitMs +
              "ms before retry..."
          );
          await delayMs(rateLimitWaitMs);
          continue;
        }
        throw new Error("Job list request failed: " + res.status);
      }

      const json = await res.json();
      if (!json.success || !json.result || !Array.isArray(json.result.jobList)) {
        throw new Error("Unexpected response: " + JSON.stringify(json).slice(0, 200));
      }
      return json.result.jobList;
    }
  }

  async function runJobListFetch(config) {
    const defaultBase = "http://localhost:3000";
    const {
      firstPosition = 0,
      totalCount = 50,
      requestDelayMs = 2000,
      rateLimitWaitMs = 60000,
      maxRateLimitRetries = 20,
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
    const skipped = { company: 0, linkedin: 0, personio: 0, salary: 0, companyApi: 0, securityClearance: 0, skills: 0 };
    let position = firstPosition;
    const totalToFetch = Math.max(0, totalCount);
    let fetched = 0;
    let requestIndex = 0;

    console.log(
      "Starting fetch: firstPosition=" +
        firstPosition +
        ", totalCount=" +
        totalCount +
        ", requestDelayMs=" +
        requestDelayMs +
        ", rateLimitWaitMs=" +
        rateLimitWaitMs +
        ", maxRateLimitRetries=" +
        maxRateLimitRetries
    );
    if (existingSet) console.log("Using existingCompanies set, size=" + existingSet.size);
    if (useCheckApi) console.log("Using check API at " + checkCompanyApiBase);

    while (fetched < totalToFetch) {
      const list = await fetchJobList(position, { rateLimitWaitMs, maxRateLimitRetries });
      if (!list.length) break;

      const skippedThisBatch = { company: 0, linkedin: 0, personio: 0, salary: 0, score: 0, companyApi: 0, securityClearance: 0, skills: 0 };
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
        if (isPersonioUrl(job.originalUrl)) {
          skipped.personio++;
          skippedThisBatch.personio++;
          continue;
        }
        if (hasSecurityClearanceTag(job.recommendationTags)) {
          skipped.securityClearance++;
          skippedThisBatch.securityClearance++;
          continue;
        }
        if (!salaryInRange(job.maxSalary)) {
          skipped.salary++;
          skippedThisBatch.salary++;
          continue;
        }
        if (!hasRequiredSkills(job, config.requiredSkills)) {
          skipped.skills++;
          skippedThisBatch.skills++;
          continue;
        }
        if (job.displayScore < 80) {
          skipped.score++;
          skippedThisBatch.score++;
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
        " | skipped: company=" + skippedThisBatch.company + ", companyApi=" + skippedThisBatch.companyApi + ", linkedin=" + skippedThisBatch.linkedin + ", personio=" + skippedThisBatch.personio + ", salary=" + skippedThisBatch.salary + ", securityClearance=" + skippedThisBatch.securityClearance + ", skills=" + skippedThisBatch.skills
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
    console.log("Done. Collected " + collected.length + " jobs. Skipped: company=" + skipped.company + ", companyApi=" + skipped.companyApi + ", linkedin=" + skipped.linkedin + ", personio=" + skipped.personio + ", salary=" + skipped.salary + ", securityClearance=" + skipped.securityClearance + ", skills=" + skipped.skills);
    console.log("Job links:", links);
    return { jobs: collected, links };
  }

  // --- CONFIG: firstPosition, totalCount; delay between joblist requests; company check API; required skills ---
  const CONFIG = {
    firstPosition: 0,
    totalCount: 50,
    requestDelayMs: 2000, // delay (ms) between each joblist request to jobright.ai (0 = no delay)
    rateLimitWaitMs: 60000, // wait between retries after HTTP 403/429/503 or network error
    maxRateLimitRetries: 20, // retries per page (first attempt + this many = max attempts for that page)
    checkCompanyApiBase: "http://localhost:3000",
    existingCompanies: null, // e.g. new Set(["Company A", "Company B"])
    // If set, job is kept only if jdCoreSkills contains at least one skill matching (case-insensitive) any of these. null/empty = no filter.
    requiredSkills: null, // e.g. ["Appian", "REST", "SQL", "JavaScript"]
  };

  window.runJobListFetch = runJobListFetch;
  window.JOBLIST_CONFIG = CONFIG;

  console.log("Usage: runJobListFetch(CONFIG). Current CONFIG: firstPosition=" + CONFIG.firstPosition + ", totalCount=" + CONFIG.totalCount + ". Set CONFIG then runJobListFetch(window.JOBLIST_CONFIG);");
})();
