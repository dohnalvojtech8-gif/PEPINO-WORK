// Dělení českého textu na slabiky.

const VOWELS = 'aáäeéěëiíoóöuúůüyý';
const isVowel = (c) => VOWELS.includes(c);
const isLetter = (c) => /\p{L}/u.test(c);

// Slova, kde pravopis neodpovídá české výslovnosti.
const EXCEPTIONS = Object.fromEntries(
  `beat beats beaty|bea-ty beatu|bea-tu flow game time life love crew cash real fame hate money|mo-ney
  baby|ba-by yeah you your team street mic mike fake fresh bass bounce scene cool boom deep freestyle|free-style
  chill vibe vibes rhyme rhymes people|peo-ple like line lines make made name home alone|a-lone vole|vo-le
  dream dreams rookie|roo-kie hype gangsta|gang-sta soul house blues break breaks shake style skate`
    .split(/\s+/)
    .map((e) => {
      const [word, split] = e.split('|');
      return [word, split || word];
    }),
);

// Předpona končící samohláskou + kořen na u-: na-učit, po-užít, ne-umím.
const HIATUS = [
  /^(?:ne)?(na|za|po|do)(?=u(?:č|k[aá]z|ž[ií]|važ|vaz|jm|jal|jat|jím|toč|smě|smá))/,
  /^(ne)(?=u(?!tr|r))/,
  /^(?:ne)?(pře)(?=u)/,
];

function hiatusPositions(word) {
  const found = new Set();
  for (const re of HIATUS) {
    const m = word.match(re);
    if (m) found.add(m[0].length);
  }
  return found;
}

// Jádra slabik jako dvojice [začátek, konec).
function nuclei(word) {
  const result = [];
  const hiatus = hiatusPositions(word);
  for (let i = 0; i < word.length; i++) {
    const c = word[i];
    const prev = word[i - 1];
    const next = word[i + 1];
    if (c === 'y' && i === 0 && next && isVowel(next)) continue; // yo, yeah
    if (isVowel(c)) {
      const diphthong = 'oae'.includes(c) && next === 'u' && !hiatus.has(i + 1);
      result.push([i, diphthong ? i + 2 : i + 1]);
      if (diphthong) i++;
      continue;
    }
    const betweenConsonants =
      prev && isLetter(prev) && !isVowel(prev) && prev !== c && (!next || (!isVowel(next) && next !== c));
    // vlk, prst, vítr, mohl; sedm, osm
    if (betweenConsonants && ('rl'.includes(c) || (c === 'm' && /(?:se|^o|[^a-z]o)[ds]$/.test(word.slice(0, i))))) {
      result.push([i, i + 1]);
    }
  }
  return result;
}

// Kde mezi dvěma jádry začíná další slabika.
function onsetStart(word, from, to) {
  const units = [];
  for (let i = from; i < to; i++) {
    const ch = word[i] === 'c' && word[i + 1] === 'h' && i + 1 < to;
    units.push([i, word.slice(i, ch ? i + 2 : i + 1)]);
    if (ch) i++;
  }
  if (!units.length) return to;
  const last = units.at(-1);
  const before = units.at(-2);
  if (before && 'rlř'.includes(last[1]) && /^(?:[pbtdkgfvhsz]|ch)$/.test(before[1])) return before[0];
  return last[0];
}

/** Rozdělí jedno slovo. `custom` je slovník oprav uživatele: { slovo: 'slo-vo' }. */
export function splitWord(word, custom = {}) {
  const lower = word.toLowerCase();
  const known = Object.hasOwn(custom, lower)
    ? custom[lower]
    : Object.hasOwn(EXCEPTIONS, lower) && EXCEPTIONS[lower];
  if (known) {
    let at = 0;
    return known.split('-').map((part) => word.slice(at, (at += part.length)));
  }
  const cores = nuclei(lower);
  if (cores.length < 2) return [word];
  const parts = [];
  let start = 0;
  for (let i = 1; i < cores.length; i++) {
    const cut = onsetStart(lower, cores[i - 1][1], cores[i][0]);
    parts.push(word.slice(start, cut));
    start = cut;
  }
  parts.push(word.slice(start));
  return parts;
}

/** Slabiky celého řádku: [{ text, word, start }], start je místo v textu. Předložky v, k, s, z se váží k dalšímu slovu. */
export function syllabify(line, custom) {
  const out = [];
  let prefix = '';
  let prefixStart = 0;
  for (const { 0: word, index } of line.normalize('NFC').matchAll(/[\p{L}\p{N}'’]+/gu)) {
    if (/^[vkszVKSZ]$/.test(word)) {
      if (!prefix) prefixStart = index;
      prefix += word + ' ';
      continue;
    }
    let start = index;
    splitWord(word, custom).forEach((part, i) => {
      out.push({ text: i ? part : prefix + part, word, start: !i && prefix ? prefixStart : start });
      start += part.length;
    });
    prefix = '';
  }
  // Osamocená předložka na konci rozepsaného řádku sama slabiku netvoří.
  if (prefix && out.length) out.at(-1).text += ' ' + prefix.trim();
  return out;
}
