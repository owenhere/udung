import type { BidPlatform } from "./api";

export interface BidFormField {
  key: string;
  label: string;
  type: "text" | "textarea" | "number" | "select" | "file" | "checkbox" | "radio";
  required: boolean;
  element: HTMLElement;
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  options?: string[];
  /** All inputs in a radio/checkbox group (when type is radio or multi-option checkbox). */
  groupInputs?: HTMLInputElement[];
  /** Lever/Greenhouse React-Select style combobox (not a native select). */
  customSelect?: boolean;
  selectControl?: HTMLElement;
  /** How the user selects an answer on the form. */
  choiceMode?: "single" | "multi" | "dropdown";
  /** Ashby Yes/No boolean question (button group, not native radio). */
  ashbyBoolean?: boolean;
  /** Ashby `data-field-path` for stable DOM lookup at fill time. */
  ashbyFieldPath?: string;
  /** Ashby location autocomplete field. */
  ashbyLocation?: boolean;
  /** Calendar / react-datepicker (Ashby Date fields, "Pick date..." inputs). */
  datePicker?: boolean;
  /** Ashby async list combobox (`aria-autocomplete="list"`): type to search, pick first option. */
  ashbyAsyncListSelect?: boolean;
  /** Ashby SMS consent radios nested inside another field entry (e.g. Phone Number). */
  ashbyNestedConsent?: boolean;
  /** Rippling location autocomplete field. */
  ripplingLocation?: boolean;
  /** Rippling async list select (`aria-autocomplete="list"`): type to search, pick first option. */
  ripplingAsyncListSelect?: boolean;
  /** Rippling MM/DD/YYYY split date inputs (`data-testid="month|day|year"`). */
  ripplingSplitDate?: boolean;
  /** HTML maxlength attribute on text/textarea inputs. */
  maxLength?: number;
  /** Stable `name` attribute for DOM lookup at fill time (Lever card fields, etc.). */
  inputName?: string;
}

export interface BidFillResult {
  ok: boolean;
  platform: BidPlatform;
  filledCount: number;
  unanswered: { label: string; key: string; suggestedCategory: string }[];
  submitted: boolean;
  captchaRequired?: boolean;
  submitClicked?: boolean;
  verificationRequired?: boolean;
  error?: string;
}

/** Extra pause after autocomplete dropdown options appear, before selecting the first. */
export const AUTOCOMPLETE_OPTIONS_SETTLE_MS = 400;
