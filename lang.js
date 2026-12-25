// Tiny dependency-free lyrics language detector.
// 1) Non-Latin scripts are detected by Unicode ranges.
// 2) Latin-script languages are scored by common "stopwords".

const SCRIPTS = [
  ['ko', /[가-힯]/g],
  ['ja', /[぀-ヿ]/g],          // hiragana/katakana (checked before Han)
  ['zh', /[一-鿿]/g],
  ['ru', /[Ѐ-ӿ]/g],
  ['ar', /[؀-ۿ]/g],
  ['he', /[֐-׿]/g],
  ['el', /[Ͱ-Ͽ]/g],
  ['hy', /[԰-֏ﬓ-ﬗ]/g], // Armenian
  ['hi', /[ऀ-ॿ]/g],
  ['th', /[฀-๿]/g],
];

const STOPWORDS = {
  en: 'the and you i to a my me it is in that of your on we all be love oh what for this so do',
  es: 'que el la de y en no me mi te tu yo un una por es lo se con como amor para pero si',
  pt: 'que de não eu você o a e é me meu minha com um uma pra se mais te do da amor',
  fr: 'je tu le la les et de que pas est un une moi toi mon ma pour dans qui ne au mais',
  it: 'che di non il la e io mi ti tu un una per sei è con ma più amore come sono',
  de: 'ich und du die der das nicht ist mich mir ein eine es zu so wir dich in auf mit',
  nl: 'ik je de het en een niet is dat mijn jij van me we zijn op wat met voor',
  tr: 've bir bu ben sen ne da de ki gibi için çok seni beni mi yok var',
  pl: 'i nie się w na to że jest jak mnie ja ty co z mi tak już',
  sv: 'jag du och det att är en inte på mig som har med för vi',
};
const SW = Object.fromEntries(
  Object.entries(STOPWORDS).map(([k, v]) => [k, new Set(v.split(' '))])
);

export const LANGUAGES = {
  en: 'English', es: 'Spanish', pt: 'Portuguese', fr: 'French', it: 'Italian',
  de: 'German', nl: 'Dutch', tr: 'Turkish', pl: 'Polish', sv: 'Swedish',
  ko: 'Korean', ja: 'Japanese', zh: 'Chinese', ru: 'Russian', ar: 'Arabic',
  he: 'Hebrew', el: 'Greek', hi: 'Hindi', th: 'Thai', hy: 'Armenian',
};

export function detectLanguage(text) {
  if (!text || text.trim().length < 20) return null;
  const letters = (text.match(/\p{L}/gu) || []).length || 1;

  // Kana means Japanese even if kanji (Han) also present.
  for (const [code, re] of SCRIPTS) {
    const n = (text.match(re) || []).length;
    if (n / letters > 0.15) return code;
  }

  const words = text.toLowerCase().match(/[\p{L}']+/gu) || [];
  if (words.length < 8) return null;
  let best = null, bestScore = 0;
  for (const [code, set] of Object.entries(SW)) {
    let s = 0;
    for (const w of words) if (set.has(w)) s++;
    if (s > bestScore) { best = code; bestScore = s; }
  }
  return bestScore / words.length > 0.08 ? best : null;
}
