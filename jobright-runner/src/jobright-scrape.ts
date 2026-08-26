import type { Page } from "puppeteer";

export type ExtractedJob = {
  ok: boolean;
  company?: string;
  title?: string;
  description?: string;
  link?: string;
  salary?: string;
  error?: string;
};

export function isLinkedInUrl(url: string): boolean {
  return /linkedin\.com/i.test((url || "").trim());
}

/** Personio ATS (Germany/EU) — not collected for US JobRight runs. */
export function isPersonioUrl(url: string): boolean {
  return /personio\.(de|com)\b/i.test((url || "").trim());
}

/**
 * Run browser code as a plain string so tsx/esbuild `__name` helpers are NOT
 * serialized into the page (that caused: "__name is not defined").
 */
async function evalJson<T>(page: Page, asyncFnSource: string): Promise<T> {
  const result = await page.evaluate(`(async () => { ${asyncFnSource} })()`);
  return result as T;
}

/** Collect job detail URLs from JobRight recommend list (scroll). */
export async function collectJobUrls(
  page: Page,
  maxJobs: number,
  excludeUrls: string[]
): Promise<string[]> {
  const maxJobsLit = JSON.stringify(maxJobs);
  const excludeLit = JSON.stringify(excludeUrls);
  return evalJson<string[]>(
    page,
    `
    const maxJobsInner = ${maxJobsLit};
    const exclude = ${excludeLit};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const excludeSet = new Set(exclude);
    const newJobUrls = new Set();
    let consecutiveNoChange = 0;
    let lastCount = 0;
    let scrollAttempts = 0;
    const maxScrollAttempts = Math.max(50, maxJobsInner * 4);

    let scrollContainer = null;
    const possibleContainers = document.querySelectorAll('main, [class*="content"], [class*="list"], [class*="jobs"]');
    for (const container of Array.from(possibleContainers)) {
      const overflow = window.getComputedStyle(container).overflowY;
      if (overflow === "auto" || overflow === "scroll") {
        scrollContainer = container;
        break;
      }
    }

    const collectVisible = () => {
      document.querySelectorAll("a[href*='/jobs/info/']").forEach((el) => {
        const href = el.getAttribute("href");
        if (href && href.includes("/jobs/info/")) {
          const fullUrl = href.startsWith("http") ? href : ("https://jobright.ai" + href);
          if (!excludeSet.has(fullUrl)) newJobUrls.add(fullUrl);
        }
      });
    };

    collectVisible();
    while (
      newJobUrls.size < maxJobsInner &&
      consecutiveNoChange < 10 &&
      scrollAttempts < maxScrollAttempts
    ) {
      scrollAttempts++;
      if (scrollContainer) {
        scrollContainer.scrollTop = scrollContainer.scrollTop + 500;
      } else {
        window.scrollBy(0, 500);
      }
      await sleep(2500);
      collectVisible();
      if (newJobUrls.size === lastCount) consecutiveNoChange++;
      else {
        consecutiveNoChange = 0;
        lastCount = newJobUrls.size;
      }
    }
    return Array.from(newJobUrls).slice(0, maxJobsInner);
    `
  );
}

/** Extract job fields from a JobRight job detail page. */
export async function extractJobFromPage(page: Page): Promise<ExtractedJob> {
  return evalJson<ExtractedJob>(
    page,
    `
    const innerTextTrim = (el) => {
      if (!el) return "";
      return (el.innerText || "").trim();
    };
    const isPromo = (text) => {
      const promo = ["up next", "deep dive", "save my spot", "register", "webinar", "event"];
      const lower = text.toLowerCase();
      return promo.some((k) => lower.includes(k));
    };

    let company = "";
    for (const selector of [
      "h2 span",
      '[class*="company-name"]',
      'h2[class*="company"]',
      'div[class*="company"] h2',
    ]) {
      const text = innerTextTrim(document.querySelector(selector));
      if (text && !isPromo(text) && text.length < 100 && text.length > 1) {
        company = text.replace(/·.*$/, "").trim();
        break;
      }
    }

    let title = "";
    for (const el of Array.from(document.querySelectorAll("h1")).slice(0, 5)) {
      const text = innerTextTrim(el);
      if (text && !isPromo(text) && text.length > 5 && text.length < 200) {
        title = text;
        break;
      }
    }

    const companySummary = innerTextTrim(
      document.querySelector('div[class^="index_company-summary"]')
    );
    const sections = Array.from(document.querySelectorAll("section")).slice(0, 10);
    const contentSections = sections.filter((section) => {
      const text = innerTextTrim(section);
      return text.length > 50 && !isPromo(text);
    });
    const responsibilities =
      contentSections.length > 0 ? innerTextTrim(contentSections[0]) : "";
    const qualification = innerTextTrim(document.querySelector("section #skills-section"));
    const description = [companySummary, responsibilities, qualification]
      .filter(Boolean)
      .join("\\n\\n");

    let link = "";
    for (const selector of ['a[class^="index_origin"]', 'a[href*="apply"]']) {
      const linkEl = document.querySelector(selector);
      if (linkEl && linkEl.href && !linkEl.href.includes("jobright.ai")) {
        link = linkEl.href.trim();
        break;
      }
    }

    let salary = "";
    const jobInfoArea =
      document.querySelector('main, [class*="job-detail"], [class*="job-info"]') ||
      document.body;
    const salaryElements = jobInfoArea.querySelectorAll(
      '[class*="salary"], [class*="compensation"], span, div'
    );
    const maxCheck = Math.min(salaryElements.length, 100);
    for (let i = 0; i < maxCheck; i++) {
      const text = innerTextTrim(salaryElements[i]);
      if (
        text &&
        text.includes("$") &&
        (text.includes("/yr") ||
          text.includes("/hr") ||
          text.includes("K") ||
          /\\d{2,3},?\\d{3}/.test(text)) &&
        text.length < 100
      ) {
        salary = text;
        break;
      }
    }

    const hasContent = Boolean(company || title || description);
    if (!hasContent) {
      return { ok: false, error: "Could not find job details on this page." };
    }
    return {
      ok: true,
      company,
      title,
      description,
      link: link || location.href,
      salary,
    };
    `
  );
}

/** Click JobRight "Already Applied" on the current job page. */
export async function markJobApplied(page: Page): Promise<{ ok: boolean; error?: string }> {
  return evalJson<{ ok: boolean; error?: string }>(
    page,
    `
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      const triggerButton = document.querySelector('button[class*="index_not-interest-button"]');
      if (!triggerButton) {
        return { ok: false, error: "Could not find dropdown trigger button" };
      }
      triggerButton.click();
      await sleep(800);
      const appliedMenuItem = document.querySelector('li[data-menu-id*="applied"]');
      if (!appliedMenuItem) {
        return { ok: false, error: "Could not find Already Applied menu item" };
      }
      const spanElement = appliedMenuItem.querySelector("span");
      if (!spanElement) {
        return { ok: false, error: "Could not find span element" };
      }
      spanElement.click();
      await sleep(500);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : "Unknown error",
      };
    }
    `
  );
}

export async function looksLoggedIntoJobRight(page: Page): Promise<boolean> {
  try {
    await page.goto("https://jobright.ai/jobs/recommend", {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    });
    await new Promise((r) => setTimeout(r, 2500));

    const state = await evalJson<{ loginModal: boolean; onJobs: boolean }>(
      page,
      `
      const text = document.body && document.body.innerText ? document.body.innerText : "";
      const loginModal =
        /Welcome back to Jobright/i.test(text) ||
        (/SIGN IN/i.test(text) && /JOIN NOW/i.test(text) && !/\\/jobs\\//i.test(location.pathname));
      const onJobs =
        /\\/jobs\\//i.test(location.pathname) ||
        document.querySelectorAll("a[href*='/jobs/info/']").length > 0;
      return { loginModal, onJobs, path: location.pathname };
      `
    );

    if (state.loginModal && !state.onJobs) return false;
    return state.onJobs;
  } catch {
    return false;
  }
}
