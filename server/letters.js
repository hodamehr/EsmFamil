export const EASY_LETTERS = ["ا", "ب", "ت", "ج", "د", "ر", "س", "ش", "ف", "ک", "ل", "م", "ن", "و", "ه", "ی"];
export const MEDIUM_LETTERS = ["چ", "ح", "خ", "ز", "ص", "ط", "ق"];
export const HARD_LETTERS = ["پ", "ث", "ذ", "ژ", "ض", "ظ", "ع", "غ", "گ"];
export const ALL_LETTERS = [...EASY_LETTERS, ...MEDIUM_LETTERS, ...HARD_LETTERS];

export const CATEGORIES = [
  "اسم",
  "فامیل",
  "شهر",
  "کشور",
  "میوه",
  "غذا",
  "اشیا",
  "اعضای بدن",
  "حیوان",
  "ماشین",
  "رنگ",
  "گل یا گیاه",
  "شغل",
  "ورزش",
];

const CHAR_MAP = {
  ي: "ی",
  ك: "ک",
  آ: "ا",
  أ: "ا",
  إ: "ا",
  ة: "ه",
  ؤ: "و",
  ئ: "ی",
};

export function normalizePersian(text) {
  return String(text ?? "")
    .trim()
    .replace(/[يكآأإةؤئ]/g, (ch) => CHAR_MAP[ch] ?? ch)
    .replace(/\s+/g, " ");
}

export function firstLetter(text) {
  const normalized = normalizePersian(text);
  return normalized.charAt(0);
}

export function letterLevel(letter) {
  const normalized = normalizePersian(letter).charAt(0);
  if (HARD_LETTERS.includes(normalized)) return "hard";
  if (MEDIUM_LETTERS.includes(normalized)) return "medium";
  return "easy";
}

export function isHardLetter(letter) {
  return HARD_LETTERS.includes(normalizePersian(letter).charAt(0));
}
