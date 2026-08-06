function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function isPlainTextInput(input: HTMLInputElement): boolean {
  const type = (input.type || "text").toLowerCase();
  return !["hidden", "file", "radio", "checkbox", "submit", "button"].includes(type);
}

export function findCustomSelectControl(container: HTMLElement): HTMLElement | null {
  if (container.querySelector("select")) return null;
  const reactSelect = container.querySelector<HTMLElement>('[class*="select__control"]');
  if (reactSelect) return reactSelect;
  const dropdownControl = container.querySelector<HTMLElement>('[class*="dropdown"] [class*="control"]');
  if (dropdownControl) return dropdownControl;
  const combobox = container.querySelector<HTMLElement>('[role="combobox"]');
  if (combobox) {
    const plainInput = Array.from(container.querySelectorAll<HTMLInputElement>("input")).find(
      isPlainTextInput
    );
    if (!plainInput) return combobox;
  }
  return null;
}

export function isCustomSelectBlock(block: HTMLElement): boolean {
  return !!findCustomSelectControl(block);
}

function optionElements(): NodeListOf<HTMLElement> {
  return document.querySelectorAll<HTMLElement>(
    '[class*="select__option"], [role="option"], [class*="menu"] [class*="option"]'
  );
}

function currentSelectValue(block: HTMLElement): string {
  const valueEl =
    block.querySelector('[class*="select__single-value"]') ||
    block.querySelector('[class*="single-value"]') ||
    block.querySelector('[class*="select__placeholder"]');
  return (valueEl?.textContent || "").trim();
}

export function isCustomSelectFilled(block: HTMLElement): boolean {
  const current = currentSelectValue(block);
  if (!current) return false;
  return !/^(select|choose|pick|please select)/i.test(current);
}

function optionMatches(target: string, optionText: string): boolean {
  const t = normalizeText(target);
  const o = normalizeText(optionText);
  if (!t || !o) return false;
  if (o === t || o.includes(t) || t.includes(o)) return true;
  if (/decline|do not wish|prefer not|wish to answer|choose not/i.test(target) && /decline/i.test(optionText)) {
    return true;
  }
  if (/^male$/i.test(target.trim()) && /^male$/i.test(optionText.trim())) return true;
  if (/^female$/i.test(target.trim()) && /^female$/i.test(optionText.trim())) return true;
  if (/no.*disability/i.test(target) && /no.*disability/i.test(optionText)) return true;
  const tWords = t.split(" ").filter((w) => w.length > 3);
  const matchedWords = tWords.filter((w) => o.includes(w));
  return matchedWords.length >= Math.min(3, tWords.length);
}

export async function readCustomSelectOptions(block: HTMLElement): Promise<string[]> {
  const control = findCustomSelectControl(block);
  if (!control) return [];

  control.click();
  await sleep(350);

  const options = Array.from(optionElements())
    .map((el) => (el.textContent || "").trim())
    .filter(Boolean);

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(150);

  return options;
}

export async function setCustomSelectValue(block: HTMLElement, value: string): Promise<boolean> {
  const control = findCustomSelectControl(block);
  if (!control || !value.trim()) return false;

  const current = currentSelectValue(block);
  if (current && optionMatches(value, current)) return true;

  control.focus();
  control.click();
  await sleep(400);

  const options = Array.from(optionElements());
  for (const opt of options) {
    const text = (opt.textContent || "").trim();
    if (optionMatches(value, text)) {
      opt.scrollIntoView({ block: "nearest" });
      opt.click();
      await sleep(250);
      return true;
    }
  }

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(100);
  return false;
}
