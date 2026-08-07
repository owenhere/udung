import type { BidPlatform, BidJobProfileInfo } from "./api";
import type { BidFillResult, BidFormField } from "./types";
import { filterGptScanFields } from "./gpt-policy";

import {
  collectAshbyFormFields,
  collectAshbyFormFieldsAsync,
  fillAshbyBidForm,
  filterAshbyScanFields,
} from "../platforms/ashby/index";
import {
  collectGreenhouseFormFields,
  collectGreenhouseFormFieldsAsync,
  fillGreenhouseBidForm,
  filterGreenhouseScanFields,
} from "../platforms/greenhouse/index";
import {
  collectLeverFormFields,
  collectLeverFormFieldsAsync,
  fillLeverBidForm,
  filterLeverScanFields,
} from "../platforms/lever/index";
import {
  collectRipplingFormFields,
  collectRipplingFormFieldsAsync,
  fillRipplingBidForm,
  filterRipplingScanFields,
} from "../platforms/rippling/index";
import {
  collectWorkableFormFields,
  collectWorkableFormFieldsAsync,
  fillWorkableBidForm,
  filterWorkableScanFields,
} from "../platforms/workable/index";
import {
  collectJobdivaFormFields,
  collectJobdivaFormFieldsAsync,
  fillJobdivaBidForm,
  filterJobdivaScanFields,
} from "../platforms/jobdiva/index";
import {
  collectApplytojobFormFields,
  collectApplytojobFormFieldsAsync,
  fillApplytojobBidForm,
  filterApplytojobScanFields,
} from "../platforms/applytojob/index";
import {
  collectGemFormFields,
  collectGemFormFieldsAsync,
  fillGemBidForm,
  filterGemScanFields,
} from "../platforms/gem/index";
import {
  collectPaylocityFormFields,
  collectPaylocityFormFieldsAsync,
  fillPaylocityBidForm,
  filterPaylocityScanFields,
} from "../platforms/paylocity/index";

/** Shared fill args dispatched from `shared/form.ts` into each platform module. */
export type BidPlatformFillParams = {
  profileInfo: BidJobProfileInfo;
  resumeProfile?: Record<string, unknown> | null;
  answers: Record<string, string>;
  pdfBytes?: ArrayBuffer | null;
  pdfFilename?: string | null;
  coverLetterDocxBytes?: ArrayBuffer | null;
  autoSubmit?: boolean;
  skipNavigate?: boolean;
  fillMode?: "all" | "profile" | "answers";
  scanFields?: Array<{
    label: string;
    key: string;
    type?: string;
    required?: boolean;
    options?: string[];
    choiceMode?: "single" | "multi" | "dropdown";
    maxLength?: number;
    inputName?: string;
    resolvedAnswer?: string;
  }>;
  greenhouseRemixEmbed?: boolean;
  gptQuestionLabels?: string[];
  profileId?: string;
  companyName?: string;
  leverCardAnswers?: Record<string, string>;
  cardTemplates?: Record<string, Array<{ label: string; type: string; options?: string[] }>>;
};

export type BidPlatformHandlers = {
  filterScanFields: (fields: BidFormField[]) => BidFormField[];
  collectFormFields: () => BidFormField[];
  collectFormFieldsAsync: () => Promise<BidFormField[]>;
  fillBidForm: (params: BidPlatformFillParams) => Promise<BidFillResult>;
};

async function fillGreenhouseWithRemixRoute(
  params: BidPlatformFillParams
): Promise<BidFillResult> {
  const { isGreenhouseRemixEmbedForm, fillGreenhouseRemixBidForm } = await import(
    "../platforms/greenhouse/remix"
  );
  const remixOnPage = isGreenhouseRemixEmbedForm();
  const useRemix = remixOnPage || params.greenhouseRemixEmbed === true;
  console.log("[HereX] greenhouse fill route", {
    useRemix,
    remixOnPage,
    greenhouseRemixEmbedFlag: params.greenhouseRemixEmbed === true,
    fillMode: params.fillMode,
    url: typeof location !== "undefined" ? location.href : "",
  });
  const remixParams = {
    profileInfo: params.profileInfo,
    resumeProfile: params.resumeProfile ?? null,
    answers: params.answers,
    pdfBytes: params.pdfBytes ?? undefined,
    pdfFilename: params.pdfFilename ?? undefined,
    coverLetterDocxBytes: params.coverLetterDocxBytes ?? undefined,
    autoSubmit: params.autoSubmit === true,
    skipNavigate: params.skipNavigate,
    fillMode: params.fillMode,
    scanFields: params.scanFields,
    gptQuestionLabels: params.gptQuestionLabels,
    profileId: params.profileId,
    companyName: params.companyName,
  };
  if (useRemix) {
    return fillGreenhouseRemixBidForm(remixParams);
  }
  console.log("[HereX] using classic fillGreenhouseBidForm (not remix embed)");
  return fillGreenhouseBidForm(remixParams);
}

const HANDLERS: Partial<Record<BidPlatform, BidPlatformHandlers>> = {
  ashby: {
    filterScanFields: filterAshbyScanFields,
    collectFormFields: collectAshbyFormFields,
    collectFormFieldsAsync: collectAshbyFormFieldsAsync,
    fillBidForm: (p) =>
      fillAshbyBidForm({
        profileInfo: p.profileInfo,
        answers: p.answers,
        pdfBytes: p.pdfBytes ?? undefined,
        pdfFilename: p.pdfFilename ?? undefined,
        coverLetterDocxBytes: p.coverLetterDocxBytes ?? undefined,
        autoSubmit: p.autoSubmit === true,
        skipNavigate: p.skipNavigate,
        fillMode: p.fillMode,
        scanFields: p.scanFields,
      }),
  },
  lever: {
    filterScanFields: filterLeverScanFields,
    collectFormFields: collectLeverFormFields,
    collectFormFieldsAsync: collectLeverFormFieldsAsync,
    fillBidForm: (p) =>
      fillLeverBidForm({
        profileInfo: p.profileInfo,
        answers: p.answers,
        pdfBytes: p.pdfBytes ?? undefined,
        pdfFilename: p.pdfFilename ?? undefined,
        coverLetterDocxBytes: p.coverLetterDocxBytes ?? undefined,
        autoSubmit: p.autoSubmit === true,
        skipNavigate: p.skipNavigate,
        fillMode: p.fillMode,
        profileRecord: p.resumeProfile ?? null,
        scanFields: p.scanFields,
        gptQuestionLabels: p.gptQuestionLabels,
        leverCardAnswers: p.leverCardAnswers,
        cardTemplates: p.cardTemplates,
      }),
  },
  greenhouse: {
    filterScanFields: filterGreenhouseScanFields,
    collectFormFields: collectGreenhouseFormFields,
    collectFormFieldsAsync: () => collectGreenhouseFormFieldsAsync(),
    fillBidForm: fillGreenhouseWithRemixRoute,
  },
  rippling: {
    filterScanFields: filterRipplingScanFields,
    collectFormFields: collectRipplingFormFields,
    collectFormFieldsAsync: () => collectRipplingFormFieldsAsync(),
    fillBidForm: (p) =>
      fillRipplingBidForm({
        profileInfo: p.profileInfo,
        answers: p.answers,
        pdfBytes: p.pdfBytes ?? undefined,
        pdfFilename: p.pdfFilename ?? undefined,
        coverLetterDocxBytes: p.coverLetterDocxBytes ?? undefined,
        autoSubmit: p.autoSubmit === true,
        skipNavigate: p.skipNavigate,
        fillMode: p.fillMode,
        scanFields: p.scanFields,
      }),
  },
  workable: {
    filterScanFields: filterWorkableScanFields,
    collectFormFields: collectWorkableFormFields,
    collectFormFieldsAsync: () => collectWorkableFormFieldsAsync(),
    fillBidForm: (p) =>
      fillWorkableBidForm({
        profileInfo: p.profileInfo,
        answers: p.answers,
        pdfBytes: p.pdfBytes ?? undefined,
        pdfFilename: p.pdfFilename ?? undefined,
        coverLetterDocxBytes: p.coverLetterDocxBytes ?? undefined,
        autoSubmit: p.autoSubmit === true,
        skipNavigate: p.skipNavigate,
        fillMode: p.fillMode,
        scanFields: p.scanFields,
      }),
  },
  jobdiva: {
    filterScanFields: filterJobdivaScanFields,
    collectFormFields: collectJobdivaFormFields,
    collectFormFieldsAsync: collectJobdivaFormFieldsAsync,
    fillBidForm: (p) =>
      fillJobdivaBidForm({
        profileInfo: p.profileInfo,
        answers: p.answers,
        pdfBytes: p.pdfBytes ?? undefined,
        autoSubmit: p.autoSubmit === true,
        skipNavigate: p.skipNavigate,
        fillMode: p.fillMode,
        scanFields: p.scanFields,
      }),
  },
  applytojob: {
    filterScanFields: filterApplytojobScanFields,
    collectFormFields: collectApplytojobFormFields,
    collectFormFieldsAsync: collectApplytojobFormFieldsAsync,
    fillBidForm: (p) =>
      fillApplytojobBidForm({
        profileInfo: p.profileInfo,
        answers: p.answers,
        pdfBytes: p.pdfBytes ?? undefined,
        autoSubmit: p.autoSubmit === true,
        skipNavigate: p.skipNavigate,
        fillMode: p.fillMode,
        scanFields: p.scanFields,
      }),
  },
  gem: {
    filterScanFields: filterGemScanFields,
    collectFormFields: collectGemFormFields,
    collectFormFieldsAsync: collectGemFormFieldsAsync,
    fillBidForm: (p) =>
      fillGemBidForm({
        profileInfo: p.profileInfo,
        answers: p.answers,
        pdfBytes: p.pdfBytes ?? undefined,
        coverLetterDocxBytes: p.coverLetterDocxBytes ?? undefined,
        autoSubmit: p.autoSubmit === true,
        skipNavigate: p.skipNavigate,
        fillMode: p.fillMode,
        scanFields: p.scanFields,
        profileId: p.profileId,
        companyName: p.companyName,
      }),
  },
  paylocity: {
    filterScanFields: filterPaylocityScanFields,
    collectFormFields: collectPaylocityFormFields,
    collectFormFieldsAsync: collectPaylocityFormFieldsAsync,
    fillBidForm: (p) =>
      fillPaylocityBidForm({
        profileInfo: p.profileInfo,
        resumeProfile: p.resumeProfile,
        answers: p.answers,
        pdfBytes: p.pdfBytes ?? undefined,
        coverLetterDocxBytes: p.coverLetterDocxBytes ?? undefined,
        autoSubmit: p.autoSubmit === true,
        skipNavigate: p.skipNavigate,
        fillMode: p.fillMode,
        scanFields: p.scanFields,
        profileId: p.profileId,
        companyName: p.companyName,
      }),
  },
};

export function getBidPlatformHandlers(platform: BidPlatform): BidPlatformHandlers | null {
  return HANDLERS[platform] ?? null;
}

export function filterScanFieldsForPlatform(
  platform: BidPlatform,
  fields: BidFormField[]
): BidFormField[] {
  const handlers = getBidPlatformHandlers(platform);
  if (handlers) return handlers.filterScanFields(fields);
  return filterGptScanFields(fields);
}
