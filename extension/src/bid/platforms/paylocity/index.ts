import type { BidFormField, BidFillResult } from "../../shared/types";
import type { BidJobProfileInfo } from "../../shared/api";
import { mapFreeformAnswerToChoiceOptions } from "../../../answer-bank-classify";
import { normalizeQuestionKey } from "../../../chatgpt-parse";
import { normalizeEmail, normalizeLinkedInUrl } from "../../../linkedin-url";
import { filterGptScanFields, GPT_ONLY_BID_STRATEGY } from "../../shared/gpt-policy";
import { maybeAutoSubmitBidApplication } from "../../shared/submit";

/** Paylocity recruiting ATS — GPT for non-file fields; multi-step Next. */
export const PAYLOCITY_BID_STRATEGY = GPT_ONLY_BID_STRATEGY;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function cleanFieldLabel(rawLabel: string): string {
  return rawLabel
    .replace(/[\*✱]/g, "")
    .replace(/\(required\)/gi, "")
    .replace(/\(optional\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isVisible(el: Element): boolean {
  const node = el as HTMLElement;
  const rect = node.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const style = window.getComputedStyle(node);
  return style.visibility !== "hidden" && style.display !== "none" && parseFloat(style.opacity) !== 0;
}

const PAYLOCITY_RESPONSIBILITIES_MAX_CHARS = 4499;

function isPaylocityResponsibilitiesField(field: { key?: string; label?: string }): boolean {
  const label = normalizeText(field.label || "");
  const key = normalizeText(field.key || "");
  if (/year/.test(label) || /year/.test(key)) return false;
  return (
    /responsibilit/.test(label) ||
    /responsibilit/.test(key) ||
    /^experience$/.test(label) ||
    (/\bexperience\b/.test(label) && /work|role|job|position|duties/.test(label)) ||
    (key.includes("experience") && !key.includes("year"))
  );
}

function truncatePaylocityValue(field: BidFormField, value: string): string {
  let v = value;
  const max =
    field.maxLength && field.maxLength > 0
      ? field.maxLength
      : isPaylocityResponsibilitiesField(field)
        ? PAYLOCITY_RESPONSIBILITIES_MAX_CHARS
        : 0;
  if (max > 0 && v.length > max) v = v.slice(0, max);
  return v;
}

const US_STATE_NAME_TO_ABBR: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA",
  colorado: "CO", connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA",
  hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS",
  kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA",
  michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT",
  nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ",
  "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND",
  ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI",
  "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
  vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV",
  wisconsin: "WI", wyoming: "WY", "district of columbia": "DC",
};

const US_STATE_ABBR_TO_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(US_STATE_NAME_TO_ABBR).map(([name, abbr]) => [
    abbr,
    name.replace(/\b\w/g, (c) => c.toUpperCase()),
  ])
);

function titleCaseStateName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Ordered state tries for Paylocity pcty-select (options are usually full names).
 * "TX" → ["Texas", "TX"]; "Texas" → ["Texas", "TX"].
 */
function stateFillTryOrder(value: string): string[] {
  const raw = value.trim();
  if (!raw) return [];
  const norm = normalizeText(raw);
  const tries: string[] = [];

  if (/^[a-z]{2}$/i.test(raw)) {
    const abbr = raw.toUpperCase();
    const name = US_STATE_ABBR_TO_NAME[abbr];
    if (name) tries.push(name);
    tries.push(abbr);
  } else {
    tries.push(titleCaseStateName(raw));
    const abbr = US_STATE_NAME_TO_ABBR[norm];
    if (abbr) tries.push(abbr);
  }
  return [...new Set(tries.filter(Boolean))];
}

function isPaylocityStateField(field: {
  label?: string;
  key?: string;
  inputName?: string;
}): boolean {
  const label = normalizeText(field.label || "");
  const id = `${field.inputName || ""} ${field.key || ""}`.toLowerCase();
  if (label === "state" || label === "province" || label.endsWith(" state")) return true;
  return /us-state|educationhistory[.\-]state|public-site-address-us-state|work-history-address-.*-us-state/.test(
    id
  );
}

function optionMatchesStateCandidate(optionText: string, candidates: string[]): boolean {
  const opt = normalizeText(optionText);
  if (!opt) return false;
  for (const cand of candidates) {
    const want = normalizeText(cand);
    if (!want) continue;
    if (opt === want) return true;
    if (/^[a-z]{2}$/.test(opt) && US_STATE_ABBR_TO_NAME[opt.toUpperCase()]) {
      const name = normalizeText(US_STATE_ABBR_TO_NAME[opt.toUpperCase()]!);
      if (name === want) return true;
    }
    if (/^[a-z]{2}$/.test(want) && US_STATE_NAME_TO_ABBR[opt]) {
      if (US_STATE_NAME_TO_ABBR[opt] === want.toUpperCase()) return true;
    }
  }
  return false;
}

/** Stable GPT / answer-bank id from DOM (matches uniqids in GPT JSON). */
function stablePaylocityInputName(el: HTMLElement | null | undefined, fallback = ""): string {
  if (!el) return fallback;
  const id = (el.id || "").trim();
  if (id.startsWith("info.")) return id.slice("info.".length);
  if (id) return id;
  const auto = (el.getAttribute("data-automation-id") || "").trim();
  if (auto.startsWith("info") && auto.length > 4) {
    // infoFirstName → firstName; infoSMS… uncommon
    return auto.replace(/^info/, "");
  }
  if (auto) return auto;
  return fallback;
}

function isHomePhoneField(field: { key?: string; label?: string; inputName?: string }): boolean {
  const blob = `${field.key || ""} ${field.label || ""} ${field.inputName || ""}`.toLowerCase();
  return /home phone/.test(blob) || field.inputName === "phone" || field.key === "paylocity-phone";
}

/** Work-history company website / phone — leave blank (form validates URL/phone). */
function isWorkHistoryCompanyWebsiteOrPhoneField(field: BidFormField): boolean {
  if (!isWorkHistoryField(field)) return false;
  const blob = `${field.label} ${field.inputName || ""}`.toLowerCase();
  return (
    /company (website|url|phone)/.test(blob) ||
    /companyUrl|companyPhone/i.test(field.inputName || "")
  );
}

function isWorkHistoryField(field: BidFormField): boolean {
  const el =
    (field.input as HTMLElement | undefined) ||
    (field.element as HTMLElement | undefined);
  if (
    el?.closest?.(
      ".work-history-group, [class*='work-history'], [id*='workHistory'], [id*='work-history'], [id*='WorkHistory'], [data-automation-id*='workHistory'], [data-automation-id*='WorkHistory'], [data-automation-id*='work-history']"
    )
  ) {
    return true;
  }
  const auto =
    (field.input as HTMLElement | undefined)?.getAttribute?.("data-automation-id") || "";
  const blob = `${field.key} ${field.inputName || ""} ${(field.input as HTMLElement)?.id || ""} ${field.element?.id || ""} ${auto}`;
  return /workHistory|work-history|candidate-work-history/i.test(blob);
}

/** Employer street / zip — never copy personal home address into work history. */
function isWorkHistoryStreetOrZipField(field: BidFormField): boolean {
  if (!isWorkHistoryField(field)) return false;
  const label = normalizeText(field.label);
  const input = (field.inputName || "").toLowerCase();
  return (
    /address line [12]|^address$/.test(label) ||
    /address-[12]|addressline|address line/i.test(input) ||
    /zip|postal/.test(label) ||
    /(^|[.\-_])zip([.\-_]|$)/i.test(input)
  );
}

/** Work-history County — leave blank (only city + state needed). */
function isWorkHistoryCountyField(field: BidFormField): boolean {
  if (!isWorkHistoryField(field)) return false;
  const label = normalizeText(field.label);
  const input = (field.inputName || "").toLowerCase();
  return label === "county" || /(^|[.\-_])county([.\-_]|$)/i.test(input);
}

function isAvailableToStartField(field: {
  label?: string;
  key?: string;
  inputName?: string;
}): boolean {
  const blob = `${field.label || ""} ${field.key || ""} ${field.inputName || ""}`.toLowerCase();
  return /available to start|date available|dateavailabletostart/i.test(blob);
}

function isBlankStateDisplay(text: string): boolean {
  const t = normalizeText(text);
  return !t || /^select( a)? state$/.test(t) || /^select$/.test(t) || t === "--";
}

function isPaylocityRepeatingLocationField(field: {
  label?: string;
  key?: string;
  inputName?: string;
}): boolean {
  const id = `${field.inputName || ""} ${field.key || ""}`;
  return /public-site-address|public-candidate-work-history|educationHistory[.\-](country|state|city)|us-state|address-(country|city|county|zip|us-state)/i.test(
    id
  );
}

/** "City, ST" is not a street — never put profile.location into Address Line 1. */
function isCityStateLocationString(value: string): boolean {
  return /^[^,]+,\s*[A-Za-z]{2}(\s+\d{5}(?:-\d{4})?)?$/i.test(value.trim());
}

function isNaAnswer(value: string): boolean {
  return /^n\/?a$/i.test(value.trim());
}

function workHistoryIndexFromFieldLocal(field: {
  key?: string;
  inputName?: string;
}): number {
  const id = `${field.inputName || ""} ${field.key || ""}`;
  const m =
    id.match(/candidate-work-history-address-(\d+)/i) ||
    id.match(/work-history-address-(\d+)/i) ||
    id.match(/workHistory[.\-][a-zA-Z]+[.\-](\d+)/i) ||
    id.match(/workHistory(?:CompanyName|Position)(\d+)/i);
  return m ? Number(m[1]) : -1;
}

function parseEmployerLocationLocal(location: string): {
  city: string;
  state: string;
  country: string;
} {
  const cleaned = (location || "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return { city: "", state: "", country: "United States" };
  const withAbbr = cleaned.match(/^(.+?),\s*([A-Za-z]{2})\s*$/);
  if (withAbbr) {
    return {
      city: withAbbr[1]!.trim(),
      state: withAbbr[2]!.toUpperCase(),
      country: "United States",
    };
  }
  const withName = cleaned.match(/^(.+?),\s*([A-Za-z][A-Za-z\s]+)$/);
  if (withName) {
    const city = withName[1]!.trim();
    const stateRaw = withName[2]!.trim();
    const abbr =
      stateRaw.length === 2
        ? stateRaw.toUpperCase()
        : US_STATE_NAME_TO_ABBR[stateRaw.toLowerCase()] || "";
    if (abbr) return { city, state: abbr, country: "United States" };
  }
  return { city: cleaned, state: "", country: "United States" };
}

function employerLocationFromResume(
  resumeProfile: Record<string, unknown> | null | undefined,
  index: number
): { city: string; state: string; country: string } | null {
  if (index < 0 || !resumeProfile) return null;
  const experience = Array.isArray(resumeProfile.experience)
    ? (resumeProfile.experience as Array<{ location?: string }>)
    : [];
  const exp = experience[index];
  if (!exp) return null;
  return parseEmployerLocationLocal(exp.location || "");
}

/** WH / personal location answer: answers → resume experience / profile (never N/A). */
function locationValueForField(
  field: BidFormField,
  answers: Record<string, string>,
  profile: BidJobProfileInfo,
  resumeProfile?: Record<string, unknown> | null
): string {
  const fromAnswers = answerForField(field, answers);
  if (fromAnswers.trim() && !isNaAnswer(fromAnswers)) return fromAnswers;

  const label = normalizeText(field.label);
  const input = (field.inputName || "").toLowerCase();
  const key = (field.key || "").toLowerCase();

  if (isWorkHistoryField(field)) {
    if (isWorkHistoryStreetOrZipField(field) || isWorkHistoryCountyField(field)) return "";
    const idx = workHistoryIndexFromFieldLocal(field);
    const loc = employerLocationFromResume(resumeProfile, idx);
    if (!loc) return "";
    if (label === "country" || /(^|[.\-_])country([.\-_]|$)/i.test(input)) {
      return loc.country || "United States";
    }
    if (label === "state" || /us-state|(^|[.\-_])state([.\-_]|$)/i.test(input) || /us-state/.test(key)) {
      return loc.state;
    }
    if (label === "city" || /(^|[.\-_])city([.\-_]|$)/i.test(input)) return loc.city;
    return "";
  }

  // Personal site-address / Available to Start — from profileInfo, never GPT N/A.
  return profileValueForField(field, profile);
}

function isCalendarDateField(field: BidFormField): boolean {
  const input = field.input;
  const ph =
    input instanceof HTMLInputElement ? input.placeholder || "" : "";
  const blob = `${field.label} ${field.key} ${field.inputName || ""} ${ph}`.toLowerCase();
  return (
    /available to start|date available|start date|end date|dateAvailable|startDate|endDate/i.test(blob) ||
    /mm\/dd\/yyyy|mm\/yyyy/i.test(ph)
  );
}

function formatTodayForPlaceholder(placeholder: string): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const yyyy = String(d.getFullYear());
  if (/mm\/yyyy/i.test(placeholder) && !/mm\/dd/i.test(placeholder)) {
    return `${mm}/${yyyy}`;
  }
  return `${mm}/${dd}/${yyyy}`;
}

function resolvePaylocityDateAnswer(value: string, field: BidFormField): string {
  const raw = value.trim();
  const ph =
    field.input instanceof HTMLInputElement ? field.input.placeholder || "MM/DD/YYYY" : "MM/DD/YYYY";
  if (/^(immediately|asap|now|today|earliest|available now)\b/i.test(raw) || /^n\/?a$/i.test(raw)) {
    return formatTodayForPlaceholder(ph);
  }
  // Year-only → MM/YYYY (graduation fields)
  if (/^\d{4}$/.test(raw) && /mm\/yyyy/i.test(ph)) {
    return `05/${raw}`;
  }
  // 2019-05 / 05.2019 → 05/2019
  const yFirst = raw.match(/^(\d{4})[.\-/](\d{1,2})$/);
  if (yFirst && /mm\/yyyy/i.test(ph)) {
    return `${String(yFirst[2]).padStart(2, "0")}/${yFirst[1]}`;
  }
  const mFirst = raw.match(/^(\d{1,2})[.\-/](\d{4})$/);
  if (mFirst && /mm\/yyyy/i.test(ph) && !/^\d{1,2}\/\d{4}$/.test(raw)) {
    return `${String(mFirst[1]).padStart(2, "0")}/${mFirst[2]}`;
  }
  // Already a date-ish value
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(raw) || /^\d{1,2}\/\d{4}$/.test(raw)) return raw;
  if (isCalendarDateField(field) && !/\d/.test(raw)) {
    return formatTodayForPlaceholder(ph);
  }
  return raw;
}

/** Map freeform GPT answers onto Paylocity dropdown option text. */
function mapPaylocityChoiceAnswer(label: string, value: string, options: string[]): string {
  const mapped = mapFreeformAnswerToChoiceOptions(label, value, options);
  if (mapped) return mapped;
  const v = normalizeText(value);
  if (!options.length) return value;

  if (/school type/i.test(label)) {
    if (/universit|college/.test(v)) {
      const hit = options.find((o) => /college|universit/i.test(o));
      if (hit) return hit;
    }
  }
  if (/degree obtained|^degree$/i.test(label)) {
    if (/ph\.?\s*d|doctor|doctoral/.test(v)) {
      const hit = options.find((o) => /doctor/i.test(o)) || options.find((o) => /^other$/i.test(o));
      if (hit) return hit;
    }
    if (/master|m\.?s\.?\b|mba/.test(v)) {
      const hit = options.find((o) => /master/i.test(o));
      if (hit) return hit;
    }
    if (/bachelor|b\.?s\.?\b|undergraduate/.test(v)) {
      const hit = options.find((o) => /bachelor/i.test(o));
      if (hit) return hit;
    }
  }
  const exact = options.find((o) => normalizeText(o) === v);
  if (exact) return exact;
  const partial = options.find((o) => normalizeText(o).includes(v) || v.includes(normalizeText(o)));
  return partial || value;
}

function shouldSkipNaPaylocityValue(field: BidFormField, value: string): boolean {
  if (!/^n\/?a$/i.test(value.trim())) return false;
  const blob = `${field.label} ${field.key} ${field.inputName || ""}`.toLowerCase();
  return (
    /address|city|state|zip|county|country|company (website|phone|url)|referred by|website|phone/.test(
      blob
    ) || isWorkHistoryField(field)
  );
}

function setReactInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.focus();
  const prototype =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (nativeSetter) nativeSetter.call(input, value);
  else input.value = value;
  input.dispatchEvent(
    new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText", data: value })
  );
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.dispatchEvent(new Event("blur", { bubbles: true }));
}

function clickElement(el: HTMLElement): void {
  el.scrollIntoView({ block: "center", behavior: "instant" });
  el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
  el.click();
}

function buttonText(el: Element): string {
  return ((el as HTMLInputElement).value || el.textContent || "").replace(/\s+/g, " ").trim();
}

/** Convert Details/job URL → Apply URL when possible. */
export function paylocityApplyUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!/paylocity\.com/i.test(u.hostname)) return url;
    const m = u.pathname.match(/\/Recruiting\/Jobs\/(?:Details|Apply)\/(\d+)/i);
    if (m) {
      u.pathname = `/Recruiting/Jobs/Apply/${m[1]}`;
      u.search = "";
      u.hash = "";
      return u.href;
    }
    const m2 = u.pathname.match(/\/recruiting\/jobs\/(?:details|apply)\/(\d+)/i);
    if (m2) {
      u.pathname = `/Recruiting/Jobs/Apply/${m2[1]}`;
      u.search = "";
      u.hash = "";
      return u.href;
    }
    return url;
  } catch {
    return url;
  }
}

export function isPaylocityApplyUrl(url = location.href): boolean {
  return /paylocity\.com/i.test(url) && /\/Recruiting\/Jobs\/Apply\//i.test(url);
}

export function isPaylocityDetailsUrl(url = location.href): boolean {
  return /paylocity\.com/i.test(url) && /\/Recruiting\/Jobs\/Details\//i.test(url);
}

type PageDataScreenerQ = {
  screenerQuestionId?: number;
  title?: string;
  isRequired?: boolean;
  answers?: Array<{ title?: string; isCorrect?: string | boolean }>;
};

function getPageData(): Record<string, unknown> | null {
  const w = window as unknown as { pageData?: Record<string, unknown> };
  return w.pageData && typeof w.pageData === "object" ? w.pageData : null;
}

function getScreenerQuestions(): PageDataScreenerQ[] {
  const pd = getPageData();
  const screener = pd?.screener as { questions?: PageDataScreenerQ[] } | undefined;
  return Array.isArray(screener?.questions) ? screener!.questions! : [];
}

export function paylocityFormRoot(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>("#applicant-tracking") ||
    document.querySelector<HTMLElement>("#app .pcty-content-area") ||
    document.querySelector<HTMLElement>("[data-automation-id='btnNext']")?.closest(".pcty-content-area") ||
    null
  );
}

export function isPaylocityFormReady(): boolean {
  if (!/paylocity\.com/i.test(location.hostname)) return false;
  if (document.querySelector("#forceUploadResumeModal") && isVisible(document.querySelector("#forceUploadResumeModal")!)) {
    return true;
  }
  if (document.querySelector('[data-automation-id="infoFirstName"], #info\\.firstName, [data-automation-id="btn-resume"]')) {
    return true;
  }
  if (document.querySelector('[data-automation-id="btnNext"], #btn-submit')) return true;
  return !!document.querySelector(".pcty-wr-container, #pcty-wr-apply-info");
}

function forceResumeModalVisible(): boolean {
  const modal = document.querySelector<HTMLElement>("#forceUploadResumeModal");
  return !!modal && isVisible(modal);
}

function paylocityFieldKey(label: string, type: string, idHint?: string): string {
  if (idHint) {
    const id = idHint.replace(/^info\./, "").replace(/[^a-zA-Z0-9]+/g, "-");
    if (id) return `paylocity-${id}`;
  }
  const norm = normalizeText(label);
  if (norm.startsWith("first name")) return "paylocity-firstName";
  if (norm.startsWith("last name")) return "paylocity-lastName";
  if (norm.startsWith("middle name")) return "paylocity-middleName";
  if (norm.includes("preferred first name") || norm === "preferred name") return "paylocity-preferredName";
  if (norm.includes("email")) return "paylocity-email";
  if (norm.includes("mobile") || norm.includes("cell")) return "paylocity-cellPhone";
  if (norm.includes("home phone")) return "paylocity-phone";
  if (norm.includes("sms") || norm.includes("permission to text")) return "paylocity-smsOptedIn";
  if (norm === "country") return "paylocity-country";
  if (norm.includes("address line 1") || norm === "address") return "paylocity-address1";
  if (norm.includes("address line 2")) return "paylocity-address2";
  if (norm === "city") return "paylocity-city";
  if (norm === "county") return "paylocity-county";
  if (norm === "state") return "paylocity-state";
  if (norm.includes("zip")) return "paylocity-zip";
  if (norm.includes("linkedin")) return "paylocity-linkedin";
  if (norm.includes("desired salary")) return "paylocity-desiredSalary";
  if (norm.includes("available to start") || norm.includes("date available")) return "paylocity-dateAvailable";
  if (norm.includes("how did you hear")) return "paylocity-howDidYouHear";
  if (norm.includes("referred by")) return "paylocity-referredBy";
  if (norm === "skills") return "paylocity-skills";
  if ((norm.includes("resume") || norm.includes("cover letter")) && type === "file") {
    return norm.includes("cover") ? "paylocity-coverLetter" : "paylocity-resume";
  }
  return `paylocity-${normalizeQuestionKey(label)}`;
}

function labelForInput(input: HTMLElement): string {
  const dataFor = input.getAttribute("data-for");
  if (dataFor) return cleanFieldLabel(dataFor);

  const autoId = input.getAttribute("data-automation-id") || "";
  const id = input.id || "";

  const wrap =
    input.closest(".form-group") ||
    input.closest('[data-automation-id$="-wrapper"]') ||
    input.closest("label")?.parentElement;

  const labelEl =
    (wrap?.querySelector("label") as HTMLElement | null) ||
    (id ? document.querySelector<HTMLElement>(`label[for="${CSS.escape(id)}"]`) : null);
  if (labelEl) {
    const clone = labelEl.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("em, .css-15fzge").forEach((n) => n.remove());
    const text = cleanFieldLabel(clone.textContent || "");
    if (text) return text;
  }

  if (autoId.startsWith("info")) {
    return cleanFieldLabel(autoId.replace(/^info/, "").replace(/([A-Z])/g, " $1"));
  }
  if (autoId.includes("public-site-address")) {
    return cleanFieldLabel(autoId.replace(/^public-site-address-/, "").replace(/-/g, " "));
  }
  return cleanFieldLabel(input.getAttribute("aria-label") || input.getAttribute("placeholder") || id || autoId);
}

function isRequiredNear(el: HTMLElement): boolean {
  const group = el.closest(".form-group, [data-automation-id$='-wrapper'], .css-1pzfyih");
  if (group?.classList.contains("form-required")) return true;
  if (group?.querySelector("em") && /\(required\)/i.test(group.textContent || "")) return true;
  if (el.hasAttribute("required")) return true;
  const label = group?.querySelector("label");
  if (label && /\(required\)/i.test(label.textContent || "")) return true;
  return false;
}

function collectRwDropdown(fieldRoot: HTMLElement): BidFormField | null {
  const widget = fieldRoot.querySelector<HTMLElement>(".rw-dropdownlist, [role='combobox'].rw-widget");
  if (!widget || !isVisible(widget)) return null;
  const label = labelForInput(widget) || cleanFieldLabel(fieldRoot.querySelector("label")?.textContent || "");
  if (!label) return null;
  const options: string[] = [];
  if (/sms|permission to text|may we contact|applied.*before|worked.*before|did you graduate/i.test(label)) {
    options.push("Yes", "No");
  } else if (/school type/i.test(label)) {
    options.push(
      "College / University",
      "High School",
      "Trade School",
      "Vocational School",
      "Other"
    );
  } else if (/degree obtained|degree/i.test(label)) {
    options.push(
      "High School Diploma",
      "Associate",
      "Bachelor",
      "Master",
      "Doctoral",
      "Other"
    );
  }
  const inputName = stablePaylocityInputName(widget, normalizeQuestionKey(label));
  const dummy = document.createElement("input");
  return {
    key: paylocityFieldKey(label, "select", widget.id || inputName),
    label,
    type: "select",
    required: isRequiredNear(widget) || /sms|permission to text/i.test(label),
    element: widget,
    input: dummy,
    options,
    customSelect: true,
    selectControl: widget,
    choiceMode: "dropdown",
    inputName,
  };
}

function collectPctySelect(wrapper: HTMLElement): BidFormField | null {
  const base =
    wrapper.querySelector<HTMLElement>("[data-automation-id$='-input-base']") ||
    wrapper.querySelector<HTMLElement>(".pcty-input-select-full-container");
  if (!base || !isVisible(base)) return null;
  const input =
    wrapper.querySelector<HTMLInputElement>("input.css-8nrzws, input[id*='address'], input[id*='state'], input[id*='country']") ||
    wrapper.querySelector<HTMLInputElement>("input");
  const label = labelForInput(input || base) || cleanFieldLabel(wrapper.querySelector("label")?.textContent || "");
  if (!label) return null;
  const options: string[] = [];
  if (/^country$/i.test(label)) {
    options.push("United States", "Canada");
  }
  const inputName = stablePaylocityInputName(input || base, normalizeQuestionKey(label));
  return {
    key: paylocityFieldKey(label, "select", input?.id || inputName),
    label,
    type: "select",
    required: isRequiredNear(wrapper) || !!input?.required,
    element: wrapper,
    input: input || document.createElement("input"),
    options,
    customSelect: true,
    selectControl: base,
    choiceMode: "dropdown",
    inputName,
  };
}

function collectRadioGroup(group: HTMLElement): BidFormField | null {
  const radios = Array.from(group.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  if (radios.length < 2) return null;
  const name = radios[0]!.name;
  const same = radios.filter((r) => r.name === name);
  if (same.length < 2) return null;
  const label =
    cleanFieldLabel(group.querySelector('[data-automation-id$="-label-span"]')?.textContent || "") ||
    cleanFieldLabel(group.querySelector("label")?.textContent || "") ||
    labelForInput(same[0]!);
  if (!label) return null;
  const options = same
    .map((r) => r.getAttribute("label") || r.value || "")
    .map(cleanFieldLabel)
    .filter(Boolean);
  const inputName = stablePaylocityInputName(same[0]!, name.replace(/^info\./, ""));
  return {
    key: paylocityFieldKey(label, "radio", name),
    label,
    type: "radio",
    required: isRequiredNear(group),
    element: group,
    input: same[0]!,
    groupInputs: same,
    options,
    choiceMode: "single",
    inputName: inputName.replace(/^info\./, "") || "howDidYouHearAboutUs",
  };
}

function collectTextField(input: HTMLInputElement | HTMLTextAreaElement): BidFormField | null {
  if (input.type === "hidden" || input.type === "file" || input.type === "radio" || input.type === "checkbox") {
    return null;
  }
  if (!isVisible(input)) return null;
  // Skip combobox search inputs inside custom selects (handled separately)
  if (input.closest("[data-automation-id$='-input-base'], .pcty-input-select-full-container, .rw-dropdownlist")) {
    return null;
  }
  const label = labelForInput(input);
  if (!label || label.length < 2) return null;
  const type = input instanceof HTMLTextAreaElement ? "textarea" : "text";
  const inputName = stablePaylocityInputName(input, normalizeQuestionKey(label));
  const field: BidFormField = {
    key: paylocityFieldKey(label, type, input.id || inputName),
    label,
    type,
    required: isRequiredNear(input) || input.required,
    element: (input.closest(".form-group") as HTMLElement) || input,
    input,
    maxLength: input.maxLength > 0 ? input.maxLength : undefined,
    inputName,
  };
  if (isPaylocityResponsibilitiesField(field)) {
    const cap = PAYLOCITY_RESPONSIBILITIES_MAX_CHARS;
    field.maxLength = field.maxLength && field.maxLength > 0 ? Math.min(field.maxLength, cap) : cap;
  }
  return field;
}

function collectFileField(input: HTMLInputElement): BidFormField | null {
  if (input.type !== "file" || !input.id) return null;
  const btn =
    document.querySelector<HTMLElement>(`[data-automation-id="${input.id}"]`) ||
    input.parentElement?.querySelector("button");
  const labelText =
    cleanFieldLabel(btn?.textContent || "") ||
    (input.id.includes("cover") ? "Cover Letter" : input.id.includes("force") || input.id.includes("resume") ? "Resume" : "File");
  const isCover = /cover/i.test(labelText) || /cover/i.test(input.id);
  const isResume = /resume/i.test(labelText) || /resume/i.test(input.id) || /forceResume/i.test(input.id);
  if (!isCover && !isResume) return null;
  return {
    key: isCover ? "paylocity-coverLetter" : "paylocity-resume",
    label: isCover ? "Cover Letter" : "Resume",
    type: "file",
    required: isResume || !!getPageData()?.requireResume,
    element: (btn as HTMLElement) || input,
    input,
  };
}

function collectScreenerSyntheticFields(): BidFormField[] {
  const out: BidFormField[] = [];
  for (const q of getScreenerQuestions()) {
    const title = cleanFieldLabel(q.title || "");
    if (!title) continue;
    const options = (q.answers || []).map((a) => cleanFieldLabel(a.title || "")).filter(Boolean);
    const dummy = document.createElement("input");
    out.push({
      key: `paylocity-screener-${q.screenerQuestionId ?? normalizeQuestionKey(title)}`,
      label: title,
      type: "select",
      required: q.isRequired !== false,
      element: document.body,
      input: dummy,
      options,
      choiceMode: "single",
    });
  }
  return out;
}

function collectVisibleDomFields(): BidFormField[] {
  const root = paylocityFormRoot() || document.body;
  const fields: BidFormField[] = [];
  const seen = new Set<string>();

  const push = (f: BidFormField | null) => {
    if (!f || seen.has(f.key)) return;
    seen.add(f.key);
    fields.push(f);
  };

  for (const input of root.querySelectorAll<HTMLInputElement>('input[type="file"]')) {
    push(collectFileField(input));
  }

  for (const group of root.querySelectorAll<HTMLElement>(".form-group, [data-automation-id$='-wrapper']")) {
    if (!isVisible(group)) continue;
    if (group.querySelector(".rw-dropdownlist, [role='combobox'].rw-widget")) {
      push(collectRwDropdown(group));
      continue;
    }
    if (group.getAttribute("type") === "dropdown-wrapper" || group.querySelector(".pcty-input-select-full-container")) {
      push(collectPctySelect(group));
      continue;
    }
    if (group.querySelector('input[type="radio"]') || group.getAttribute("role") === "radiogroup") {
      const rg =
        group.querySelector<HTMLElement>('[role="radiogroup"]') ||
        (group as HTMLElement);
      push(collectRadioGroup(rg));
    }
  }

  for (const input of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "input:not([type=file]):not([type=hidden]):not([type=radio]):not([type=checkbox]), textarea"
  )) {
    push(collectTextField(input));
  }

  // Screener multi-choice on later steps (often radio / button groups)
  for (const q of root.querySelectorAll<HTMLElement>(".screener-question, [class*='screener']")) {
    if (!isVisible(q)) continue;
    const title = cleanFieldLabel(q.querySelector(".section-heading, h3, h4, label")?.textContent || "");
    if (!title) continue;
    const radios = Array.from(q.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    if (radios.length) {
      push({
        key: paylocityFieldKey(title, "radio"),
        label: title,
        type: "radio",
        required: true,
        element: q,
        input: radios[0]!,
        groupInputs: radios,
        options: radios.map((r) => cleanFieldLabel(r.value || r.getAttribute("label") || "")).filter(Boolean),
        choiceMode: "single",
      });
    }
  }

  return fields;
}

export function collectPaylocityFormFields(): BidFormField[] {
  const dom = collectVisibleDomFields();
  const synthetic = collectScreenerSyntheticFields();
  const seen = new Set(dom.map((f) => normalizeQuestionKey(f.label)));
  const merged = [...dom];
  for (const s of synthetic) {
    if (seen.has(normalizeQuestionKey(s.label))) continue;
    seen.add(normalizeQuestionKey(s.label));
    merged.push(s);
  }
  return merged;
}

export async function collectPaylocityFormFieldsAsync(): Promise<BidFormField[]> {
  await sleep(400);
  return collectPaylocityFormFields();
}

export function filterPaylocityScanFields(fields: BidFormField[]): BidFormField[] {
  return filterGptScanFields(fields);
}

function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0]!, last: "" };
  return { first: parts[0]!, last: parts.slice(1).join(" ") };
}

function parseLocation(location: string): {
  street: string;
  city: string;
  state: string;
  zip: string;
  country: string;
} {
  const raw = location.trim().replace(/\s+/g, " ");
  if (!raw) return { street: "", city: "", state: "", zip: "", country: "United States" };

  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) {
    const last = parts[parts.length - 1]!;
    const stateZip = last.match(/^([A-Za-z]{2})\s*(\d{5}(?:-\d{4})?)?$/);
    if (stateZip) {
      return {
        street: parts.slice(0, -2).join(", "),
        city: parts[parts.length - 2]!,
        state: stateZip[1]!.toUpperCase(),
        zip: stateZip[2] || "",
        country: "United States",
      };
    }
  }
  if (parts.length === 2) {
    const stateZip = parts[1]!.match(/^([A-Za-z]{2})\s*(\d{5}(?:-\d{4})?)?$/);
    if (stateZip) {
      return {
        street: "",
        city: parts[0]!,
        state: stateZip[1]!.toUpperCase(),
        zip: stateZip[2] || "",
        country: "United States",
      };
    }
  }
  return { street: raw, city: "", state: "", zip: "", country: "United States" };
}

function answerForField(field: BidFormField, answers: Record<string, string>): string {
  // Never reuse personal street/zip (or any answer) for employer street/zip fields.
  if (isWorkHistoryStreetOrZipField(field)) return "";

  const inputHyphen = field.inputName ? field.inputName.replace(/\./g, "-") : "";
  const inputDotted = field.inputName ? field.inputName.replace(/-/g, ".") : "";
  const variants = [
    field.key,
    field.inputName || "",
    inputHyphen,
    inputDotted,
    field.inputName ? `paylocity-${field.inputName}` : "",
    inputHyphen ? `paylocity-${inputHyphen}` : "",
  ].filter(Boolean);
  for (const key of variants) {
    const raw = key ? answers[key]?.trim() : "";
    // GPT "N/A" must not block profile / resume location fill.
    if (raw && !isNaAnswer(raw)) return raw;
  }
  // Repeating Country/State/City/Zip/County labels must NOT fall back to bare label —
  // that steals personal zip (78254) into work-history employer zip, etc.
  if (isPaylocityRepeatingLocationField(field) || isWorkHistoryField(field)) {
    return "";
  }
  const byLabel = [
    normalizeQuestionKey(field.label),
    field.label.toLowerCase(),
    normalizeText(field.label),
  ];
  for (const key of byLabel) {
    const raw = key ? answers[key]?.trim() : "";
    if (raw && !isNaAnswer(raw)) return raw;
  }
  return (
    Object.entries(answers).find(
      ([k, v]) =>
        normalizeQuestionKey(k) === normalizeQuestionKey(field.label) &&
        v?.trim() &&
        !isNaAnswer(v)
    )?.[1] || ""
  );
}

function profileValueForField(field: BidFormField, profile: BidJobProfileInfo): string {
  // Never fill home phone; never push personal address into work-history employer location.
  if (isHomePhoneField(field)) return "";
  if (isWorkHistoryField(field) || isWorkHistoryStreetOrZipField(field)) return "";
  if (isWorkHistoryCountyField(field)) return "";

  const key = field.key;
  const label = normalizeText(field.label);
  const input = (field.inputName || "").toLowerCase();
  const { first, last } = splitName(profile.name || "");
  const loc = parseLocation(profile.location || "");

  if (key === "paylocity-firstName" || label.startsWith("first name")) return first;
  if (key === "paylocity-lastName" || label.startsWith("last name")) return last;
  if (key === "paylocity-email" || label.includes("email")) return normalizeEmail(profile.email);
  if (key === "paylocity-cellPhone" || label.includes("mobile") || label.includes("cell")) {
    return profile.phone || "";
  }
  if (key === "paylocity-linkedin" || label.includes("linkedin")) return normalizeLinkedInUrl(profile.linkedin);
  // Address Line 1: ONLY real street. Never dump "San Antonio, TX" into the street
  // autocomplete — that clears City/State on Paylocity's address widget.
  if (
    key === "paylocity-address1" ||
    label.includes("address line 1") ||
    /public-site-address-address-1/i.test(key) ||
    /public-site-address-address-1/i.test(input)
  ) {
    if (loc.street && !isCityStateLocationString(loc.street)) return loc.street;
    return "";
  }
  if (
    key === "paylocity-city" ||
    label === "city" ||
    /public-site-address-city/i.test(key) ||
    /public-site-address-city/i.test(input)
  ) {
    return loc.city;
  }
  // Personal site-address state (pcty key is public-site-address-us-state, not paylocity-state).
  if (
    !isWorkHistoryField(field) &&
    (key === "paylocity-state" ||
      label === "state" ||
      /us-state/.test(key) ||
      /us-state/.test(input) ||
      /public-site-address.*state/.test(key))
  ) {
    return loc.state;
  }
  if (
    key === "paylocity-zip" ||
    label.includes("zip") ||
    /public-site-address-zip/i.test(key) ||
    /public-site-address-zip/i.test(input)
  ) {
    return loc.zip;
  }
  if (
    key === "paylocity-country" ||
    label === "country" ||
    /public-site-address-country/i.test(key)
  ) {
    return loc.country || "United States";
  }
  // Personal county — leave blank (resume often invents one; not in profile JSON).
  if (label === "county" || /public-site-address-county/i.test(key) || /public-site-address-county/i.test(input)) {
    return "";
  }
  if (key === "paylocity-smsOptedIn" || label.includes("sms") || label.includes("permission to text")) {
    return "Yes";
  }
  if (key === "paylocity-howDidYouHear" || label.includes("how did you hear")) {
    return "Online Job Board";
  }
  if (isAvailableToStartField(field) || (isCalendarDateField(field) && /available to start|date available/i.test(label))) {
    const ph =
      field.input instanceof HTMLInputElement ? field.input.placeholder || "MM/DD/YYYY" : "MM/DD/YYYY";
    return formatTodayForPlaceholder(ph);
  }
  return "";
}

async function uploadToFileInput(input: HTMLInputElement, bytes: ArrayBuffer, filename: string): Promise<boolean> {
  const file = new File([bytes], filename, {
    type: filename.endsWith(".pdf")
      ? "application/pdf"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await sleep(500);
  return !!input.files?.length;
}

async function uploadPaylocityResume(pdfBytes: ArrayBuffer): Promise<boolean> {
  const forceInput =
    document.querySelector<HTMLInputElement>("#btn-forceResume") ||
    document.querySelector<HTMLInputElement>('input[type="file"][id*="forceResume"]');
  if (forceInput && forceResumeModalVisible()) {
    const ok = await uploadToFileInput(forceInput, pdfBytes, "resume.pdf");
    if (ok) {
      await sleep(1500);
      // Modal may close after parse; also ensure in-form resume if present
    }
  }

  const resumeInput =
    document.querySelector<HTMLInputElement>("#btn-resume") ||
    document.querySelector<HTMLInputElement>('input[type="file"][data-automation-id="btn-resume"], input#btn-resume');
  if (resumeInput && (!resumeInput.files || resumeInput.files.length === 0)) {
    await uploadToFileInput(resumeInput, pdfBytes, "resume.pdf");
  }

  const fillCb = document.querySelector<HTMLInputElement>("#useAttachedResumeToFillOutApplication");
  if (fillCb && !fillCb.checked) {
    fillCb.click();
    await sleep(200);
  }

  await waitForPaylocityResumeAutofill();
  return !!(
    document.querySelector<HTMLInputElement>("#btn-resume")?.files?.length ||
    document.querySelector<HTMLInputElement>("#btn-forceResume")?.files?.length ||
    !forceResumeModalVisible()
  );
}

/** Wait until Paylocity finishes resume parse (work history / info fields appear). */
export async function waitForPaylocityResumeAutofill(timeoutMs = 20000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  // Force-upload modal must close first.
  while (Date.now() < deadline && forceResumeModalVisible()) {
    await sleep(400);
  }
  await sleep(800);

  while (Date.now() < deadline) {
    const workGroups = document.querySelectorAll(".work-history-group").length;
    const companyFilled = Array.from(
      document.querySelectorAll<HTMLInputElement>('[id^="workHistory.companyName"], [data-automation-id^="workHistoryCompanyName"]')
    ).some((el) => (el.value || "").trim().length > 0);
    const firstName = document.querySelector<HTMLInputElement>(
      '[data-automation-id="infoFirstName"], #info\\.firstName'
    );
    const nameFilled = !!(firstName && (firstName.value || "").trim());

    if (workGroups > 0 || companyFilled || nameFilled) {
      // Extra settle so education / address widgets finish hydrating.
      await sleep(1200);
      return true;
    }
    await sleep(400);
  }
  await sleep(1000);
  return false;
}

async function selectRwDropdown(
  control: HTMLElement,
  value: string,
  opts?: { stateField?: boolean }
): Promise<boolean> {
  const tries = opts?.stateField ? stateFillTryOrder(value) : [value.trim()].filter(Boolean);
  if (!tries.length) return false;
  if (normalizeText(tries[0]!) === "--") return false;

  const picker =
    control.querySelector<HTMLElement>(".rw-dropdownlist-picker, .rw-btn, .rw-select") || control;

  const collectOptions = (): HTMLElement[] => {
    const owns = control.getAttribute("aria-owns");
    const list =
      (owns ? document.getElementById(owns) : null) ||
      document.querySelector<HTMLElement>(".rw-popup .rw-list, .rw-popup, [id$='__listbox']");
    return Array.from(
      (list || document).querySelectorAll<HTMLElement>(".rw-list-option, [role='option'], li")
    ).filter((el) => {
      if (!isVisible(el) && el.offsetParent === null) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
      }
      const t = (el.textContent || "").trim();
      return t.length > 0 && t !== "--";
    });
  };

  for (const tryValue of tries) {
    clickElement(picker);
    await sleep(400);
    const options = collectOptions();
    const want = normalizeText(tryValue);
    const match =
      options.find((o) =>
        opts?.stateField
          ? optionMatchesStateCandidate(o.textContent || "", [tryValue])
          : normalizeText(o.textContent || "") === want
      ) ||
      options.find((o) => normalizeText(o.textContent || "") === want) ||
      options.find((o) => normalizeText(o.textContent || "").startsWith(want)) ||
      options.find((o) => want.startsWith(normalizeText(o.textContent || "")));

    if (match) {
      clickElement(match);
      await sleep(300);
      const shown = normalizeText(control.querySelector(".rw-input")?.textContent || "");
      if (
        shown === want ||
        shown.includes(want) ||
        want.includes(shown) ||
        (opts?.stateField && optionMatchesStateCandidate(shown, [tryValue]))
      ) {
        return true;
      }
      return true;
    }

    // No option for this form — close and try alternate (e.g. Texas → TX).
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await sleep(200);
  }

  return false;
}

async function selectPctyDropdown(
  control: HTMLElement,
  input: HTMLInputElement | null,
  value: string,
  opts?: { stateField?: boolean }
): Promise<boolean> {
  const tries = opts?.stateField
    ? stateFillTryOrder(value)
    : [value.trim()].filter(Boolean);
  if (!tries.length) return false;

  const clearSelection = async () => {
    const clearIcon = control
      .closest("[data-automation-id$='-wrapper'], .css-1pzfyih")
      ?.querySelector<HTMLElement>('[aria-label="delete"]');
    if (clearIcon) {
      const clearBtn = clearIcon.closest("[tabindex]") as HTMLElement | null;
      clickElement(clearBtn || clearIcon);
      await sleep(200);
    }
  };

  const openDropdown = async () => {
    clickElement(control);
    await sleep(200);
    const expand =
      control.querySelector<HTMLElement>(".pcty-input-select__dropdown-icon, [aria-label='expand']") ||
      control
        .closest("[data-automation-id$='-wrapper']")
        ?.querySelector<HTMLElement>(".pcty-input-select__dropdown-icon, [aria-label='expand']");
    if (expand) {
      const expandBtn = expand.closest("[tabindex]") as HTMLElement | null;
      clickElement(expandBtn || expand);
      await sleep(350);
    }
  };

  const collectOptions = (): HTMLElement[] => {
    const listId =
      control.getAttribute("aria-owns") ||
      control.id?.replace(/-select-wrapper$/, "-dropdown-list-container") ||
      "";
    let listRoot =
      (listId ? document.getElementById(listId) : null) ||
      (listId
        ? document.querySelector<HTMLElement>(`[id="${CSS.escape(listId)}"]`)
        : null);
    // Portal / delayed mount: use the visible listbox (last opened).
    if (!listRoot || listRoot.getBoundingClientRect().height < 2) {
      const visibles = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[id$="-dropdown-list-container"], [role="listbox"]'
        )
      ).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      listRoot = visibles[visibles.length - 1] || listRoot;
    }
    return Array.from(
      (listRoot || document).querySelectorAll<HTMLElement>(
        '[role="option"], .pcty-input-select__option, [class*="option"]'
      )
    ).filter((el) => {
      const t = (el.textContent || "").trim();
      const r = el.getBoundingClientRect();
      return t.length > 0 && r.width > 0 && r.height > 0;
    });
  };

  const readShown = (): string => {
    const raw =
      control
        .closest("[data-automation-id$='-wrapper']")
        ?.querySelector(".input-select-input-single-value")?.textContent ||
      input?.value ||
      "";
    return isBlankStateDisplay(raw) ? "" : normalizeText(raw);
  };

  // State: prefer full name (Texas) then abbr (TX); type into filter + click option.
  if (opts?.stateField && input) {
    for (const tryValue of tries) {
      await clearSelection();
      await openDropdown();
      setReactInputValue(input, tryValue);
      await sleep(550);

      let options = collectOptions();
      if (!options.length) {
        await sleep(400);
        options = collectOptions();
      }
      const match =
        options.find((o) => optionMatchesStateCandidate(o.textContent || "", [tryValue])) ||
        options.find((o) => normalizeText(o.textContent || "") === normalizeText(tryValue)) ||
        options.find((o) =>
          normalizeText(o.textContent || "").startsWith(normalizeText(tryValue))
        );

      if (match) {
        match.scrollIntoView({ block: "nearest" });
        clickElement(match);
        await sleep(400);
        const shown = readShown();
        if (shown && optionMatchesStateCandidate(shown, tries)) return true;
        if (shown && normalizeText(shown) === normalizeText(tryValue)) return true;
        // Selection may have applied even if display text is slow to update.
        if (!isBlankStateDisplay(
          control
            .closest("[data-automation-id$='-wrapper']")
            ?.querySelector(".input-select-input-single-value")?.textContent || ""
        )) {
          return true;
        }
      }

      // Type + Enter when list filtered but option role missing
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await sleep(150);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await sleep(350);
      const shown = readShown();
      if (shown && optionMatchesStateCandidate(shown, tries)) return true;

      // No match for this form — Escape and try next (Texas → TX).
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await sleep(200);
      if (input.value) {
        setReactInputValue(input, "");
        await sleep(100);
      }
    }
    return false;
  }

  await clearSelection();
  await openDropdown();

  const options = collectOptions();
  for (const tryValue of tries) {
    const want = normalizeText(tryValue);
    const match =
      options.find((o) => optionMatchesStateCandidate(o.textContent || "", [tryValue])) ||
      options.find((o) => normalizeText(o.textContent || "") === want) ||
      options.find((o) => normalizeText(o.textContent || "").startsWith(want)) ||
      options.find((o) => normalizeText(o.textContent || "").includes(want));
    if (match) {
      clickElement(match);
      await sleep(350);
      return true;
    }
  }

  if (input) {
    for (const tryValue of tries) {
      setReactInputValue(input, tryValue);
      await sleep(350);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await sleep(150);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await sleep(300);
      const shown = readShown();
      if (shown && (normalizeText(shown) === normalizeText(tryValue) || optionMatchesStateCandidate(shown, [tryValue]))) {
        return true;
      }
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await sleep(150);
    }
  }
  return false;
}

async function fillRadio(field: BidFormField, value: string): Promise<boolean> {
  const inputs = field.groupInputs || [];
  if (!inputs.length) return false;
  const options = inputs.map((r) => r.getAttribute("label") || r.value || "");
  const mapped = mapFreeformAnswerToChoiceOptions(field.label, value, options) || value;
  const want = normalizeText(mapped);
  const match =
    inputs.find((r) => normalizeText(r.getAttribute("label") || r.value || "") === want) ||
    inputs.find((r) => {
      const opt = normalizeText(r.getAttribute("label") || r.value || "");
      return opt.includes(want) || want.includes(opt);
    }) ||
    // Friend / Employee ↔ Friend or Family Member, etc.
    inputs.find((r) => {
      const opt = normalizeText(r.getAttribute("label") || r.value || "");
      if (/online job board/.test(want) && /online job board/.test(opt)) return true;
      if (/friend/.test(want) && /friend/.test(opt)) return true;
      if (/employee/.test(want) && /employee/.test(opt)) return true;
      if (/company website/.test(want) && /company website/.test(opt)) return true;
      return false;
    });
  if (!match) return false;
  const label = match.closest("label") as HTMLElement | null;
  if (label) clickElement(label);
  else {
    match.checked = true;
    match.dispatchEvent(new Event("change", { bubbles: true }));
    match.click();
  }
  await sleep(150);
  return !!match.checked || match.getAttribute("aria-checked") === "true";
}

async function fillPaylocityField(field: BidFormField, value: string, pdfBytes?: ArrayBuffer | null): Promise<boolean> {
  if (!value.trim() && field.type !== "file") return false;
  if (shouldSkipNaPaylocityValue(field, value)) return false;

  if (field.type === "file") {
    if (!pdfBytes || !(field.input instanceof HTMLInputElement)) return false;
    if (field.key === "paylocity-coverLetter") return false;
    return uploadToFileInput(field.input, pdfBytes, "resume.pdf");
  }

  // Synthetic screener placeholders — skip until real DOM appears
  if (field.key.startsWith("paylocity-screener-") && field.element === document.body) {
    return false;
  }

  if (field.type === "radio") {
    return fillRadio(field, value);
  }

  if (field.customSelect && field.selectControl) {
    if (field.selectControl.classList.contains("rw-dropdownlist") || field.selectControl.getAttribute("role") === "combobox") {
      if (isPaylocityStateField(field)) {
        return selectRwDropdown(field.selectControl, value, { stateField: true });
      }
      const opts = field.options?.length ? field.options : ["Yes", "No"];
      const mapped = mapPaylocityChoiceAnswer(field.label, value, opts);
      return selectRwDropdown(field.selectControl, mapped);
    }
    const input = field.input instanceof HTMLInputElement ? field.input : null;
    // Address state (pcty-select): type Texas first; if nothing selectable, retry TX.
    if (isPaylocityStateField(field)) {
      return selectPctyDropdown(field.selectControl, input, value, { stateField: true });
    }
    const opts = field.options?.length ? field.options : [];
    const mapped = opts.length ? mapPaylocityChoiceAnswer(field.label, value, opts) : value;
    return selectPctyDropdown(field.selectControl, input, mapped);
  }

  if (field.input instanceof HTMLInputElement || field.input instanceof HTMLTextAreaElement) {
    // Never fill home phone on Paylocity.
    if (isHomePhoneField(field)) return false;
    // Never fill work-history company website / phone.
    if (isWorkHistoryCompanyWebsiteOrPhoneField(field)) {
      if (field.input.value?.trim()) {
        setReactInputValue(field.input, "");
        await sleep(40);
      }
      return false;
    }
    // Never fill work-history county — only city + state.
    if (isWorkHistoryCountyField(field)) {
      if (field.input.value?.trim()) {
        setReactInputValue(field.input, "");
        await sleep(40);
      }
      return false;
    }
    // Never fill employer street/zip — resume often copies personal home address here.
    if (isWorkHistoryStreetOrZipField(field)) {
      if (field.input.value?.trim()) {
        setReactInputValue(field.input, "");
        await sleep(40);
      }
      return false;
    }

    let v = value;

    if (isCalendarDateField(field)) {
      v = resolvePaylocityDateAnswer(v, field);
    }

    // Address: if GPT gave full line and this is personal address1, use street portion
    if (
      !isWorkHistoryField(field) &&
      (field.key === "paylocity-address1" ||
        /address line 1/i.test(field.label) ||
        /public-site-address-address-1/i.test(field.key) ||
        /public-site-address-address-1/i.test(field.inputName || ""))
    ) {
      const parsed = parseLocation(value);
      if (parsed.street && !isCityStateLocationString(parsed.street)) v = parsed.street;
      else if (isCityStateLocationString(value) || !parsed.street) {
        // Never type "San Antonio, TX" into street autocomplete.
        return false;
      }
    }
    if (!isWorkHistoryField(field) && field.key === "paylocity-city" && value.includes(",")) {
      v = parseLocation(value).city || value;
    }
    if (!isWorkHistoryField(field) && field.key === "paylocity-state" && value.includes(",")) {
      v = parseLocation(value).state || value;
    }
    if (!isWorkHistoryField(field) && field.key === "paylocity-zip" && value.includes(",")) {
      v = parseLocation(value).zip || value;
    }

    // Skip N/A on optional address line 2 / referred by when empty is better
    if (/^n\/?a$/i.test(v.trim()) && /address line 2|referred by/i.test(field.label)) {
      v = "";
    }
    if (!v.trim()) return false;

    v = truncatePaylocityValue(field, v);

    // Clear then refill responsibilities so resume-parse junk is replaced.
    if (isPaylocityResponsibilitiesField(field) && field.input.value?.trim()) {
      setReactInputValue(field.input, "");
      await sleep(80);
    }

    setReactInputValue(field.input, v);
    await sleep(80);
    return true;
  }

  return false;
}

function findNextOrSubmitButton(): { el: HTMLElement; kind: "next" | "submit" } | null {
  const next =
    document.querySelector<HTMLElement>('[data-automation-id="btnNext"]') ||
    document.querySelector<HTMLElement>("#btn-submit");
  if (next && isVisible(next) && !(next as HTMLButtonElement).disabled) {
    const text = buttonText(next);
    // Paylocity keeps id="btn-submit" on "Next Step" — never treat Next as final submit.
    if (/next/i.test(text)) return { el: next, kind: "next" };
    if (/^submit application$/i.test(text) || /^submit$/i.test(text)) {
      return { el: next, kind: "submit" };
    }
    // Unknown label on the footer CTA: prefer next while progress shows not-last step.
    const progress = progressStepText();
    const stepMatch = progress.match(/step\s+(\d+)\s+of\s+(\d+)/i);
    if (stepMatch) {
      const cur = Number(stepMatch[1]);
      const total = Number(stepMatch[2]);
      if (cur < total) return { el: next, kind: "next" };
    }
    if (/submit/i.test(text) && !/next/i.test(text)) return { el: next, kind: "submit" };
    return { el: next, kind: "next" };
  }

  for (const btn of document.querySelectorAll<HTMLElement>("button, [role='button']")) {
    if (!isVisible(btn)) continue;
    const text = buttonText(btn);
    if (/^next step$/i.test(text) || /^next$/i.test(text) || /^continue$/i.test(text)) {
      return { el: btn, kind: "next" };
    }
    if (/^submit application$/i.test(text) || /^submit$/i.test(text)) {
      return { el: btn, kind: "submit" };
    }
  }
  return null;
}

/** Visible validation / toast errors after a failed Next click. */
function collectPaylocityValidationErrors(): string[] {
  const errors: string[] = [];

  for (const el of document.querySelectorAll<HTMLElement>(
    ".toast-message:not(.hidden-animated), .field-validation-error, .validation-summary-errors li"
  )) {
    if (!isVisible(el)) continue;
    const text = (el.textContent || "").replace(/\s+/g, " ").trim().replace(/^:\s*/, "");
    if (!text || text.length < 3 || text.length > 240) continue;
    if (/powered by|privacy policy|e-verify/i.test(text)) continue;
    if (!errors.includes(text)) errors.push(text);
  }

  // Helper footnotes always exist (e.g. phone format) — only keep error-like copy.
  for (const el of document.querySelectorAll<HTMLElement>(".type-footnote:not(.hidden)")) {
    if (!isVisible(el)) continue;
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (!text || text.length < 3 || text.length > 240) continue;
    if (/international numbers|optional|mm\/dd|powered by|privacy|e-verify/i.test(text)) continue;
    if (!/(required|invalid|must |please |error|enter a|enter your|select |missing|cannot|can't|at least|too long|character)/i.test(text)) {
      continue;
    }
    if (!errors.includes(text)) errors.push(text);
  }

  for (const el of document.querySelectorAll<HTMLElement>("[aria-invalid='true'], .form-group.has-error, .input-validation-error")) {
    if (!isVisible(el)) continue;
    const label = cleanFieldLabel(
      el.closest(".form-group")?.querySelector("label")?.textContent ||
        el.getAttribute("data-for") ||
        el.getAttribute("aria-label") ||
        ""
    );
    if (label && !errors.some((e) => e.includes(label))) {
      errors.push(`${label} is invalid or required`);
    }
  }
  return errors.slice(0, 5);
}

/**
 * True only for a real Paylocity confirmation — never the apply form itself.
 * Next Step is not submit; failed Next must never look like success.
 */
export function isPaylocityApplicationSubmitted(): boolean {
  const href = (location.href || "").toLowerCase();
  // Still on the apply wizard → not submitted.
  if (/\/recruiting\/jobs\/apply\//i.test(href)) {
    if (document.querySelector('[data-automation-id="btnNext"], #btn-submit, #pcty-wr-apply-info')) {
      return false;
    }
  }

  if (/\/(thank|thanks|confirmation|submitted|complete)\b/i.test(href)) return true;

  const body = (document.body?.innerText || "").replace(/\s+/g, " ").trim();
  if (
    /thank you for (your )?applying/i.test(body) ||
    /thanks for applying/i.test(body) ||
    /your application (has been|was) submitted/i.test(body) ||
    /we (have )?received your application/i.test(body) ||
    /application (has been )?successfully submitted/i.test(body)
  ) {
    // Guard: acknowledgement copy on the form can mention "submitting" — require thank-you tone.
    if (/\/recruiting\/jobs\/apply\//i.test(href) && document.querySelector("#pcty-wr-apply-info, [data-automation-id='btnNext']")) {
      return false;
    }
    return true;
  }

  if (
    document.querySelector(
      ".application-confirmation, [data-automation-id='application-confirmation'], [data-qa='application-confirmation']"
    )
  ) {
    return true;
  }

  return false;
}

async function clickNextAndWaitForAdvance(beforeProgress: string): Promise<{
  advanced: boolean;
  errors: string[];
}> {
  const nav = findNextOrSubmitButton();
  if (!nav || nav.kind !== "next") {
    return { advanced: false, errors: ["Next Step button not found"] };
  }

  const fieldsBefore = collectVisibleDomFields()
    .map((f) => f.key)
    .sort()
    .join("|");

  clickElement(nav.el);
  await sleep(1800);

  const waitDeadline = Date.now() + 10000;
  while (Date.now() < waitDeadline) {
    const after = progressStepText();
    if (after && beforeProgress && after !== beforeProgress) {
      return { advanced: true, errors: [] };
    }

    const fieldsAfter = collectVisibleDomFields()
      .map((f) => f.key)
      .sort()
      .join("|");
    // Step advanced if the visible field set clearly changed (and we're not still on identical step-1 info).
    if (fieldsAfter && fieldsBefore && fieldsAfter !== fieldsBefore) {
      const stillStep1 = /step\s+1\b/i.test(after || beforeProgress || "");
      const stillInfo = !!document.querySelector("#pcty-wr-apply-info");
      if (!(stillStep1 && stillInfo && after === beforeProgress)) {
        // If progress text unchanged but field keys changed substantially, treat as advance.
        if (!after || !beforeProgress || after !== beforeProgress || fieldsAfter.length !== fieldsBefore.length) {
          if (after !== beforeProgress || Math.abs(fieldsAfter.length - fieldsBefore.length) > 20) {
            return { advanced: true, errors: [] };
          }
        }
      }
    }

    await sleep(400);
  }

  const after = progressStepText();
  if (after && beforeProgress && after !== beforeProgress) {
    return { advanced: true, errors: [] };
  }

  const errors = collectPaylocityValidationErrors();
  return {
    advanced: false,
    errors: errors.length ? errors : ["Next Step did not advance — check required fields"],
  };
}

async function clickApplyOnDetailsPage(): Promise<boolean> {
  const links = Array.from(
    document.querySelectorAll<HTMLAnchorElement>("a.apply-link-marker, a.apply-button, a[href*='/Jobs/Apply/']")
  ).filter((a) => isVisible(a) && /apply/i.test(a.textContent || ""));
  const best = links[0];
  if (!best) return false;
  // Prefer navigation via href rewrite handled by background; still click if on details
  clickElement(best);
  await sleep(2000);
  return true;
}

export async function preparePaylocityApplyPage(): Promise<{
  ok: boolean;
  steps: number;
  error?: string;
}> {
  let steps = 0;

  if (isPaylocityDetailsUrl()) {
    const applyHref = paylocityApplyUrl(location.href);
    if (applyHref !== location.href) {
      location.href = applyHref;
      return { ok: false, steps: 1, error: "Navigating to Paylocity apply URL…" };
    }
    await clickApplyOnDetailsPage();
    steps++;
    await sleep(2500);
  }

  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (isPaylocityFormReady()) {
      return { ok: true, steps };
    }
    if (isPaylocityDetailsUrl()) {
      await clickApplyOnDetailsPage();
      steps++;
    }
    await sleep(500);
  }

  return {
    ok: false,
    steps,
    error: "Could not find Paylocity application form on this page.",
  };
}

function progressStepText(): string {
  return (
    document.querySelector(".progress-header")?.textContent?.replace(/\s+/g, " ").trim() ||
    ""
  );
}

export async function fillPaylocityBidForm(params: {
  profileInfo: BidJobProfileInfo;
  resumeProfile?: Record<string, unknown> | null;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  coverLetterDocxBytes?: ArrayBuffer | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
  scanFields?: Array<{
    key: string;
    label: string;
    type?: string;
    required?: boolean;
    options?: string[];
    resolvedAnswer?: string;
  }>;
  profileId?: string;
  companyName?: string;
}): Promise<BidFillResult> {
  const {
    profileInfo,
    resumeProfile,
    answers,
    pdfBytes,
    coverLetterDocxBytes,
    autoSubmit,
    skipNavigate,
    fillMode = "all",
    scanFields,
    profileId,
    companyName,
  } = params;

  if (isPaylocityApplicationSubmitted()) {
    return {
      ok: true,
      platform: "paylocity",
      filledCount: 0,
      unanswered: [],
      submitted: true,
    };
  }

  if (!skipNavigate) {
    const prep = await preparePaylocityApplyPage();
    if (!prep.ok && !isPaylocityFormReady()) {
      return {
        ok: false,
        platform: "paylocity",
        filledCount: 0,
        unanswered: [],
        submitted: false,
        error: prep.error || "Could not reach Paylocity application form",
      };
    }
  } else {
    await sleep(800);
  }

  if (!isPaylocityFormReady()) {
    return {
      ok: false,
      platform: "paylocity",
      filledCount: 0,
      unanswered: [],
      submitted: false,
      error: "Paylocity application form not found",
    };
  }

  const shouldFillProfile = fillMode === "all" || fillMode === "profile";
  const shouldFillAnswers = fillMode === "all" || fillMode === "answers";

  let filledCount = 0;
  const unanswered: BidFillResult["unanswered"] = [];
  const unansweredSeen = new Set<string>();

  if (shouldFillProfile && pdfBytes) {
    if (await uploadPaylocityResume(pdfBytes)) filledCount++;
  }

  if (fillMode === "profile") {
    return {
      ok: true,
      platform: "paylocity",
      filledCount,
      unanswered: [],
      submitted: false,
    };
  }

  if (!shouldFillAnswers) {
    return {
      ok: true,
      platform: "paylocity",
      filledCount,
      unanswered: [],
      submitted: false,
    };
  }

  const resolvedByKey = new Map<string, string>();
  for (const snap of scanFields || []) {
    if (snap.resolvedAnswer?.trim()) {
      resolvedByKey.set(snap.key, snap.resolvedAnswer.trim());
      const bare = snap.key.replace(/^paylocity-/, "");
      if (bare) resolvedByKey.set(bare, snap.resolvedAnswer.trim());
    }
  }

  const maxSteps = 8;
  for (let step = 0; step < maxSteps; step++) {
    if (isPaylocityApplicationSubmitted()) {
      return {
        ok: true,
        platform: "paylocity",
        filledCount,
        unanswered: [],
        submitted: true,
      };
    }

    const beforeProgress = progressStepText();
    const fields = collectVisibleDomFields();

    // Prefer preferred answers: resolved → answers map → profile defaults
    for (const field of fields) {
      if (field.type === "file") {
        if (field.key === "paylocity-coverLetter" && coverLetterDocxBytes && field.input instanceof HTMLInputElement) {
          if (await uploadToFileInput(field.input, coverLetterDocxBytes, "cover-letter.docx")) {
            filledCount++;
          }
        }
        continue;
      }

      // Always leave home phone empty on Paylocity.
      if (isHomePhoneField(field)) {
        if (field.input instanceof HTMLInputElement && field.input.value) {
          setReactInputValue(field.input, "");
        }
        continue;
      }

      // Never fill work-history company website / phone (optional; URL/phone validation).
      if (isWorkHistoryCompanyWebsiteOrPhoneField(field)) {
        if (
          (field.input instanceof HTMLInputElement || field.input instanceof HTMLTextAreaElement) &&
          field.input.value?.trim()
        ) {
          setReactInputValue(field.input, "");
          await sleep(40);
        }
        continue;
      }

      // Never fill work-history county — only city + state.
      if (isWorkHistoryCountyField(field)) {
        if (
          (field.input instanceof HTMLInputElement || field.input instanceof HTMLTextAreaElement) &&
          field.input.value?.trim()
        ) {
          setReactInputValue(field.input, "");
          await sleep(40);
        }
        continue;
      }

      let value =
        resolvedByKey.get(field.key) ||
        (field.inputName ? resolvedByKey.get(field.inputName) : "") ||
        (field.inputName ? resolvedByKey.get(field.inputName.replace(/\./g, "-")) : "") ||
        "";
      const isLocationLike =
        isPaylocityRepeatingLocationField(field) ||
        isAvailableToStartField(field) ||
        isPaylocityStateField(field) ||
        normalizeText(field.label) === "city" ||
        normalizeText(field.label) === "county" ||
        /address line [12]/i.test(field.label) ||
        /zip|postal/i.test(normalizeText(field.label));

      // Location / Available to Start: never trust GPT "N/A"; use profile + experience.
      if (isLocationLike) {
        const locValue = locationValueForField(field, answers, profileInfo, resumeProfile);
        if (locValue.trim() && !isNaAnswer(locValue)) value = locValue;
        else if (isNaAnswer(value)) value = "";
        else if (!value.trim()) {
          value = locValue;
        }
      } else {
        value =
          value ||
          answerForField(field, answers) ||
          profileValueForField(field, profileInfo);
      }

      // Available to Start: always today if still blank.
      if (isAvailableToStartField(field) && !value.trim()) {
        value = profileValueForField(field, profileInfo);
      }

      // Personal / WH state: if display still blank, force profile / experience again.
      if (isPaylocityStateField(field) && !value.trim()) {
        value = locationValueForField(field, answers, profileInfo, resumeProfile);
      }

      // Match screener synthetic keys by label
      if (!value.trim()) {
        for (const [k, v] of Object.entries(answers)) {
          if (k.startsWith("paylocity-screener-") && normalizeQuestionKey(k) === normalizeQuestionKey(field.label)) {
            value = v;
            break;
          }
          if (
            k.startsWith("paylocity-screener-") &&
            normalizeQuestionKey(field.label) ===
              normalizeQuestionKey(
                (scanFields || []).find((s) => s.key === k)?.label || ""
              )
          ) {
            value = v;
            break;
          }
        }
        if (!value.trim() && scanFields?.length) {
          const snap = scanFields.find(
            (s) =>
              s.key.startsWith("paylocity-screener-") &&
              normalizeQuestionKey(s.label) === normalizeQuestionKey(field.label)
          );
          if (snap) {
            value = resolvedByKey.get(snap.key) || answerForField({ ...field, key: snap.key, label: snap.label }, answers);
          }
        }
      }

      // Work-history employer street/zip: always clear — never keep personal home address.
      if (isWorkHistoryStreetOrZipField(field)) {
        if (
          (field.input instanceof HTMLInputElement || field.input instanceof HTMLTextAreaElement) &&
          field.input.value?.trim()
        ) {
          setReactInputValue(field.input, "");
          await sleep(40);
        }
        continue;
      }

      if (!value.trim()) {
        if (field.required && !unansweredSeen.has(field.key)) {
          unansweredSeen.add(field.key);
          unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
        }
        continue;
      }

      // Always rewrite responsibilities even if resume autofill left text.
      if (isPaylocityResponsibilitiesField(field) && field.input instanceof HTMLTextAreaElement) {
        setReactInputValue(field.input, "");
        await sleep(60);
      }

      // Always rewrite WH / personal city when we have a location answer (overwrite resume junk / empty).
      if (
        normalizeText(field.label) === "city" &&
        field.input instanceof HTMLInputElement &&
        value.trim() &&
        normalizeText(field.input.value || "") !== normalizeText(value)
      ) {
        setReactInputValue(field.input, "");
        await sleep(40);
      }

      if (await fillPaylocityField(field, value, pdfBytes)) {
        filledCount++;
        unansweredSeen.delete(field.key);
      } else if (field.required && !unansweredSeen.has(field.key)) {
        unansweredSeen.add(field.key);
        unanswered.push({ label: field.label, key: field.key, suggestedCategory: "other" });
      }
    }

    // Second pass: personal + work-history states that still show "Select a state".
    for (const field of fields) {
      if (!field.customSelect || !isPaylocityStateField(field)) continue;
      const shown =
        field.selectControl
          ?.closest("[data-automation-id$='-wrapper']")
          ?.querySelector(".input-select-input-single-value")?.textContent ||
        (field.selectControl?.querySelector(".rw-input") as HTMLElement | null)?.textContent ||
        "";
      if (!isBlankStateDisplay(shown)) continue;
      const value = locationValueForField(field, answers, profileInfo, resumeProfile);
      if (!value.trim()) continue;
      if (await fillPaylocityField(field, value, pdfBytes)) {
        filledCount++;
        unansweredSeen.delete(field.key);
      }
    }

    // Third pass: cities still empty + Available to Start (after state selects settle).
    for (const field of fields) {
      if (normalizeText(field.label) === "city" && field.input instanceof HTMLInputElement) {
        const value = locationValueForField(field, answers, profileInfo, resumeProfile);
        if (!value.trim()) continue;
        if (normalizeText(field.input.value || "") === normalizeText(value)) continue;
        setReactInputValue(field.input, "");
        await sleep(40);
        if (await fillPaylocityField(field, value, pdfBytes)) {
          filledCount++;
          unansweredSeen.delete(field.key);
        }
        continue;
      }
      if (!isAvailableToStartField(field)) continue;
      const input = field.input;
      if (!(input instanceof HTMLInputElement)) continue;
      if (input.value?.trim()) continue;
      const value = profileValueForField(field, profileInfo);
      if (!value.trim()) continue;
      if (await fillPaylocityField(field, value, pdfBytes)) {
        filledCount++;
      }
    }

    // Drop unanswered that we later filled
    for (let i = unanswered.length - 1; i >= 0; i--) {
      if (!unansweredSeen.has(unanswered[i]!.key)) unanswered.splice(i, 1);
    }

    const nav = findNextOrSubmitButton();
    if (!nav) break;

    if (nav.kind === "submit") {
      // Final Submit only when auto-submit is enabled.
      if (!autoSubmit) {
        return {
          ok: true,
          platform: "paylocity",
          filledCount,
          unanswered: unanswered.filter((u) => unansweredSeen.has(u.key)),
          submitted: false,
        };
      }
      const submitResult = await maybeAutoSubmitBidApplication({
        platform: "paylocity",
        autoSubmit,
        unanswered: unanswered.filter((u) => unansweredSeen.has(u.key)),
        fillMode,
        settleMs: 1500,
        profileEmail: profileInfo.email,
        profileId,
        companyName,
      });
      return {
        ok: true,
        platform: "paylocity",
        filledCount,
        unanswered: unanswered.filter((u) => unansweredSeen.has(u.key)),
        submitted: submitResult.submitted,
        captchaRequired: submitResult.captchaRequired,
        submitClicked: submitResult.submitClicked,
      };
    }

    // Always advance via Next Step so later pages can be filled.
    // Next Step is NOT submit — never mark submitted just because we clicked it.
    const advance = await clickNextAndWaitForAdvance(beforeProgress);
    if (!advance.advanced) {
      const detail = advance.errors.slice(0, 3).join("; ");
      return {
        ok: false,
        platform: "paylocity",
        filledCount,
        unanswered: unanswered.filter((u) => unansweredSeen.has(u.key)),
        submitted: false,
        error: detail
          ? `Next Step failed: ${detail}`
          : "Next Step failed — form did not advance (validation errors).",
      };
    }
  }

  if (isPaylocityApplicationSubmitted()) {
    return {
      ok: true,
      platform: "paylocity",
      filledCount,
      unanswered: [],
      submitted: true,
    };
  }

  const submitResult = await maybeAutoSubmitBidApplication({
    platform: "paylocity",
    autoSubmit,
    unanswered: unanswered.filter((u) => unansweredSeen.has(u.key)),
    fillMode,
    settleMs: 1200,
    profileEmail: profileInfo.email,
    profileId,
    companyName,
  });

  return {
    ok: true,
    platform: "paylocity",
    filledCount,
    unanswered: unanswered.filter((u) => unansweredSeen.has(u.key)),
    submitted: submitResult.submitted,
    captchaRequired: submitResult.captchaRequired,
    submitClicked: submitResult.submitClicked,
  };
}
