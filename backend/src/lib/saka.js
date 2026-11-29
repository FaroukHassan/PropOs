// backend/src/lib/saka.js — Sukna (سكنة), Sakanly's search assistant for sakanly.com.
// Reads what a visitor types (English or Arabic, Egyptian or Gulf wording), works out what they want
// (type, budget, area, who for, when, features), matches it against live listings and writes a short
// reply. Works on its own; if ANTHROPIC_API_KEY is set, Claude writes a warmer reply and can catch
// requests the rules miss, with the rule-based result as the fallback.

// The assistant's name, in one place so it is easy to change
const NAME = { en: process.env.SAKA_NAME_EN || 'Sukna', ar: process.env.SAKA_NAME_AR || 'سكنة' };

const AR_DIGITS = { '٠': 0, '١': 1, '٢': 2, '٣': 3, '٤': 4, '٥': 5, '٦': 6, '٧': 7, '٨': 8, '٩': 9 };
const norm = s => String(s || '')
  .replace(/[٠-٩]/g, d => AR_DIGITS[d])
  .replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .toLowerCase();

// What each listing type is called, so people can ask the way they talk
const TYPES = {
  master: /master|ماستر|attached bath|private bath|حمام خاص|بحمام/,
  partition: /partition|بارتيشن|بارتشن|بارتيشين|partion|بارتيش/,
  bed: /bed ?space|bedspace|\bbed\b|سرير|بيد ?سبيس|بيدسبيس/,
  room: /\broom\b|غرفه|اوضه|روم\b|رووم/,
  studio: /studio|استوديو|ستوديو|ستديو/,
  oneBed: /\b1 ?br\b|1 ?bed(room)?|one ?bed(room)?|1 ?bhk|غرفه وصاله|غرفه و صاله|وان بيدروم|بيدروم واحد|اوضه وصاله/,
  twoBed: /\b2 ?br\b|2 ?bed(room)?s?|two ?bed(room)?s?|غرفتين|تو بيدروم/,
  flat: /apartment|flat|شقه كامله|شقه/,
  holiday: /holiday|vacation|nightly|per night|airbnb|short stay|عطله|اجازه|بالليله|ليله|ليالي|سياحي/,
};
const GENDER = [
  ['LADIES', /ladies|lady|girls?|female|women|woman|بنات|بنت|سيدات|ستات|حريم|بناتي/],
  ['MEN', /\bmen\b|\bmale\b|boys?|guys?|gents|رجال|شباب|ولاد|رجاله/],
  ['MIX', /mix(ed)?|ميكس|مختلط/],
];
const COUPLE = /couple|married|husband|wife|زوجين|متزوج|متجوز|زوجي|زوجتي|مراتي|جوزي/;
const NOW = /\bnow\b|today|asap|immediate|urgent|right away|حالا|فوري|دلوقتي|النهارده|اليوم|بسرعه/;
const MONTHS = [
  [/jan(uary)?|يناير|كانون الثاني/, 0], [/feb(ruary)?|فبراير|شباط/, 1], [/mar(ch)?\b|مارس|اذار/, 2], [/apr(il)?|ابريل|نيسان/, 3],
  [/\bmay\b|مايو|ايار/, 4], [/june?|يونيو|حزيران/, 5], [/july?|يوليو|تموز/, 6], [/aug(ust)?|اغسطس|اب\b/, 7],
  [/sep(t|tember)?|سبتمبر|ايلول/, 8], [/oct(ober)?|اكتوبر|تشرين الاول/, 9], [/nov(ember)?|نوفمبر|تشرين الثاني/, 10], [/dec(ember)?|ديسمبر|كانون الاول/, 11],
];
const NEXT_MONTH = /next month|الشهر الجاي|الشهر القادم|الشهر اللي جاي|اول الشهر/;
const FEATURES = [
  ['balcony', /balcon|بلكون|بلكونه|شرفه/], ['window', /window|شباك|نافذه/], ['bathroom', /bath|حمام/],
  ['parking', /parking|باركنج|موقف|جراج/], ['gym', /gym|جيم/], ['pool', /pool|حمام سباحه|بيسين|مسبح/],
  ['fridge', /fridge|تلاجه|ثلاجه/], ['wifi', /wifi|wi-fi|internet|انترنت|نت\b/], ['metro', /metro|مترو/],
];
// Areas people name, mapped to what our buildings are called
const AREAS = [
  [/tecom|barsha|al barsha|برشا|تيكوم|تيكم|البرشا/, 'barsha'],
  [/business bay|بيزنس باي|الخليج التجاري|بزنس باي/, 'business bay'],
  [/meydan|ميدان|riviera|ريفييرا|ريفيرا|mbr/, 'meydan'],
  [/marina|مارينا/, 'marina'], [/jvc|jumeirah village|قريه جميرا/, 'jumeirah village'],
  [/downtown|داون ?تاون|برج خليفه/, 'downtown'], [/jlt|lakes|ابراج بحيرات/, 'jlt'],
];

function parseBudget(q) {
  const t = norm(q).replace(/,(?=\d{3})/g, '');
  const nums = [...t.matchAll(/(\d+(?:\.\d+)?)\s*(k|الف|ألف|آلاف|الاف)?/g)]
    .map(m => ({ v: Number(m[1]) * (m[2] ? 1000 : 1), at: m.index }))
    .filter(n => n.v >= 300 && n.v <= 60000);
  if (!nums.length) return {};
  const before = i => t.slice(Math.max(0, i - 24), i);
  const out = {};
  for (const n of nums) {
    const b = before(n.at);
    if (/(under|below|less than|max|up to|within|around|about|اقل من|اقل|تحت|لحد|حتي|بحدود|في حدود|حوالي|مش اكتر من|ما يزيد عن)\s*$/.test(b)) out.max = n.v;
    else if (/(from|above|over|more than|min|at least|^من|\sمن|فوق|اكتر من|اكثر من)\s*$/.test(b)) out.min = n.v;
    else out.max = n.v; // the latest number wins, so "cheaper" follow-ups replace the old budget
  }
  if (out.min && out.max && out.min > out.max) delete out.min;
  if (nums.length >= 2 && /between|ما بين|بين|-|to|لـ|ل /.test(t) && !out.min) {
    const [a, c] = nums.map(n => n.v).sort((x, y) => x - y);
    out.min = a; out.max = c;
  }
  return out;
}

function parse(q) {
  const t = norm(q);
  const f = { types: [], features: [] };
  for (const [k, re] of Object.entries(TYPES)) if (re.test(t)) f.types.push(k);
  // "room" on its own is any private room; with "master" it means master only
  if (f.types.includes('master')) f.types = f.types.filter(x => x !== 'room' && x !== 'partition');
  if (f.types.includes('oneBed') || f.types.includes('twoBed') || f.types.includes('studio')) f.types = f.types.filter(x => x !== 'flat' && x !== 'room');
  for (const [g, re] of GENDER) if (re.test(t)) { f.gender = g; break; }
  if (COUPLE.test(t)) f.couple = true;
  if (NOW.test(t)) f.now = true;
  for (const [re, m] of MONTHS) if (re.test(t)) { f.month = m; break; }
  if (f.month == null && NEXT_MONTH.test(t)) f.month = (new Date().getUTCMonth() + 1) % 12;
  for (const [k, re] of FEATURES) if (re.test(t)) f.features.push(k);
  for (const [re, a] of AREAS) if (re.test(t)) { f.area = a; break; }
  Object.assign(f, parseBudget(q));
  // "2000 per month" vs "300 a night"
  if (/night|ليله/.test(t) && f.max && !f.types.includes('holiday')) f.types.push('holiday');
  return f;
}

// What kind of listing a room or home is, in Saka's words
function typeOf(l) {
  if (l.listing === 'home') return l.bedrooms === 0 ? ['holiday', 'studio'] : ['holiday', l.bedrooms === 1 ? 'oneBed' : l.bedrooms === 2 ? 'twoBed' : 'flat'];
  if (l.listing === 'flat') return [l.bedrooms === 0 ? 'studio' : l.bedrooms === 1 ? 'oneBed' : l.bedrooms === 2 ? 'twoBed' : 'flat', 'flat'];
  const out = [];
  const text = norm(`${l.code} ${l.amenities || ''}`);
  if (l.kind === 'BED' || /^b\d|bed/.test(norm(l.code))) out.push('bed');
  else if (l.kind === 'STUDIO') out.push('studio');
  else {
    out.push('room', 'partition');
    if (TYPES.master.test(text) || /master|maid/.test(text)) out.push('master');
  }
  return out;
}

function matches(l, f, { relax = [] } = {}) {
  const kinds = typeOf(l);
  if (f.types.length && !relax.includes('type')) {
    const want = f.types.filter(x => x !== 'flat' || f.types.length === 1);
    if (want.length && !want.some(x => kinds.includes(x))) return false;
  }
  const price = f.couple && l.coupleRate ? l.coupleRate : l.price ?? l.monthlyRent ?? (l.nightlyRate ? l.nightlyRate : null);
  const nightly = l.listing === 'home' && !l.monthlyRent;
  if (!relax.includes('budget') && price != null && !nightly) {
    if (f.max && price > f.max * 1.05) return false;
    if (f.min && price < f.min * 0.95) return false;
  }
  if (!relax.includes('budget') && nightly && f.max && f.types.includes('holiday') && l.nightlyRate > f.max * 1.05) return false;
  if (f.gender && !relax.includes('gender') && l.occupancy) {
    if (f.gender === 'LADIES' && l.occupancy !== 'LADIES') return false;
    if (f.gender === 'MEN' && l.occupancy === 'LADIES') return false;
  }
  if (f.couple && !relax.includes('couple') && l.listing === 'room' && !l.coupleRate && (l.capacity || 1) < 2) return false;
  if (f.area && !relax.includes('area')) {
    const where = norm(`${l.building} ${l.area || ''}`);
    if (!where.includes(f.area) && !(f.area === 'barsha' && /tecom|barsha|تيكوم/.test(where))) return false;
  }
  if (f.now && !relax.includes('when') && l.availableFrom && new Date(l.availableFrom) > new Date(Date.now() + 3 * 864e5)) return false;
  if (f.month != null && !relax.includes('when') && l.availableFrom) {
    const now = new Date();
    const year = f.month < now.getUTCMonth() ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
    if (new Date(l.availableFrom) > new Date(Date.UTC(year, f.month + 1, 0))) return false;
  }
  return true;
}

function score(l, f) {
  let s = 0;
  const text = norm(`${l.amenities || ''}`);
  for (const k of f.features) if (FEATURES.find(([n]) => n === k)[1].test(text)) s += 2;
  if (l.photos && l.photos.length) s += 1;
  if (!l.availableFrom) s += 1;
  const price = l.price ?? l.monthlyRent;
  if (f.max && price) s += Math.max(0, 1 - Math.abs(f.max - price) / f.max); // closest to budget first
  return s;
}

const LABEL = {
  en: { master: 'master room', partition: 'partition', room: 'private room', bed: 'bed space', studio: 'studio', oneBed: 'one-bedroom', twoBed: 'two-bedroom', flat: 'apartment', holiday: 'holiday stay' },
  ar: { master: 'ماستر روم', partition: 'بارتيشن', room: 'غرفة خاصة', bed: 'سرير (بيد سبيس)', studio: 'استوديو', oneBed: 'غرفة وصالة', twoBed: 'غرفتين وصالة', flat: 'شقة', holiday: 'إقامة عطلة' },
};
const AREA_LABEL = { barsha: ['Barsha Heights (TECOM)', 'برشا هايتس (تيكوم)'], 'business bay': ['Business Bay', 'الخليج التجاري'], meydan: ['Meydan', 'ميدان'], marina: ['Dubai Marina', 'دبي مارينا'], 'jumeirah village': ['JVC', 'قرية جميرا'], downtown: ['Downtown', 'داون تاون'], jlt: ['JLT', 'أبراج بحيرات جميرا'] };
const MONTH_NAME = { en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'], ar: ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'] };
const aed = (n, lang) => (lang === 'ar' ? `${Number(n).toLocaleString('en')} درهم` : `AED ${Number(n).toLocaleString('en')}`);

function describe(f, lang) {
  const ar = lang === 'ar';
  const parts = [];
  const types = f.types.filter(x => !(x === 'flat' && f.types.length > 1)).map(x => LABEL[lang][x]);
  if (types.length) parts.push(types.join(ar ? ' أو ' : ' or '));
  if (f.gender === 'LADIES') parts.push(ar ? 'للبنات' : 'for ladies');
  if (f.gender === 'MEN') parts.push(ar ? 'للشباب' : 'for men');
  if (f.couple) parts.push(ar ? 'لزوجين' : 'for a couple');
  if (f.area) parts.push((ar ? 'في ' : 'in ') + AREA_LABEL[f.area][ar ? 1 : 0]);
  if (f.max && f.min) parts.push(ar ? `بين ${aed(f.min, lang)} و${aed(f.max, lang)}` : `between ${aed(f.min, lang)} and ${aed(f.max, lang)}`);
  else if (f.max) parts.push(ar ? `في حدود ${aed(f.max, lang)}` : `up to ${aed(f.max, lang)}`);
  else if (f.min) parts.push(ar ? `من ${aed(f.min, lang)}` : `from ${aed(f.min, lang)}`);
  if (f.now) parts.push(ar ? 'جاهز للسكن الآن' : 'ready now');
  else if (f.month != null) parts.push(ar ? `من ${MONTH_NAME.ar[f.month]}` : `from ${MONTH_NAME.en[f.month]}`);
  return parts.join(ar ? '، ' : ', ');
}

function reply(f, results, relaxed, lang, total) {
  const ar = lang === 'ar';
  const what = describe(f, lang);
  if (!f.types.length && !f.max && !f.area && !f.gender && f.month == null && !f.now) {
    return ar
      ? `أهلاً! أنا ${NAME.ar} من سكنلي 👋 لدينا ${total} مكان متاح الآن، وهذه بعضها. أخبرني عمّا تبحث عنه (بارتيشن، ماستر روم، استوديو…) وميزانيتك والمنطقة، وسأختار لك الأنسب.`
      : `Hi! I’m ${NAME.en} from Sakanly 👋 We have ${total} places free right now. Here are some, and tell me what you’re after (partition, master room, studio…), your budget and area, and I’ll narrow it down.`;
  }
  if (!results.length) {
    return ar
      ? `بحثت عن ${what} ولم أجد شيئاً متاحاً الآن. اترك رقمك أو راسلنا على واتساب وسيبلغك فريقنا فور توفّر مكان، فالقائمة تتحدّث يومياً.`
      : `I looked for ${what} and nothing is free right now. Leave your number or WhatsApp us and the team will tell you the moment something opens up — listings change daily.`;
  }
  const n = results.length;
  if (relaxed.length) {
    const what2 = { budget: ar ? 'السعر' : 'the budget', area: ar ? 'المنطقة' : 'the area', type: ar ? 'النوع' : 'the type', when: ar ? 'الميعاد' : 'the date', gender: ar ? 'السكن' : 'who it’s for', couple: ar ? 'السعة' : 'capacity' };
    const loosened = relaxed.map(r => what2[r]).join(ar ? ' و' : ' and ');
    return ar
      ? `لم أجد ${what} تماماً، لكن إذا توسّعنا قليلاً في ${loosened} لديّ ${n} خيار قريب مما تريد 👇`
      : `Nothing matches ${what} exactly, but if we stretch ${loosened} a little I have ${n} close options 👇`;
  }
  return ar
    ? `وجدت لك ${n} ${n === 1 ? 'خياراً' : 'خيارات'}: ${what} 👇 اضغط «احجز معاينة» أو راسلنا على واتساب بخصوص أيٍّ منها.`
    : `I found ${n} ${n === 1 ? 'match' : 'matches'} — ${what} 👇 Tap “Book a viewing” or WhatsApp us about any of them.`;
}

function search(listings, q, lang = 'en', limit = 9) {
  const f = parse(q);
  // a listing with no price yet is not ready to show
  listings = listings.filter(l => (l.price || 0) > 0 || (l.monthlyRent || 0) > 0 || (l.nightlyRate || 0) > 0);
  let relaxed = [];
  let list = listings.filter(l => matches(l, f));
  for (const step of [['when'], ['budget'], ['area'], ['when', 'budget'], ['budget', 'area'], ['gender', 'budget'], ['type']]) {
    if (list.length) break;
    if (step.some(s => (s === 'budget' && !f.max && !f.min) || (s === 'area' && !f.area) || (s === 'when' && !f.now && f.month == null) || (s === 'gender' && !f.gender) || (s === 'type' && !f.types.length))) continue;
    list = listings.filter(l => matches(l, f, { relax: step }));
    relaxed = step;
  }
  list = list.map(l => ({ l, s: score(l, f) })).sort((a, b) => b.s - a.s || (a.l.price ?? a.l.monthlyRent ?? 0) - (b.l.price ?? b.l.monthlyRent ?? 0)).map(x => x.l);
  return { filters: f, relaxed, results: list.slice(0, limit), more: Math.max(0, list.length - limit), reply: reply(f, list, relaxed, lang, listings.length) };
}

// Optional: let Claude write the reply (and pick listings) when an API key is set
async function withClaude(listings, q, lang, history, base) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  const brief = listings.slice(0, 120).map(l => ({
    id: l.id, type: typeOf(l)[0], listing: l.listing, code: l.code, building: l.building, area: l.area, apartment: l.apartment,
    price: l.price ?? l.monthlyRent ?? null, couplesPrice: l.coupleRate ?? null, nightly: l.nightlyRate ?? null, who: l.occupancy, from: l.availableFrom, features: l.amenities, bedrooms: l.bedrooms,
  }));
  const system = `You are ${NAME.en} (${NAME.ar} in Arabic), the friendly search assistant on sakanly.com for Sakanly Stay (Dubai): shared rooms and partitions, master rooms, bed spaces, studios, apartments and holiday homes.
Answer in ${lang === 'ar' ? 'simple, friendly Modern Standard Arabic' : 'English'}, warm and short (2–3 sentences, one emoji at most). Only recommend listings from the JSON below; never invent prices, places or availability.
If nothing fits, say so honestly and suggest leaving a number or WhatsApp. Never ask for passwords or payment details.
Return ONLY JSON: {"reply": string, "ids": [listing ids best first, max 9]}.
Listings: ${JSON.stringify(brief)}`;
  const messages = [...(history || []).slice(-6).map(h => ({ role: h.role === 'saka' ? 'assistant' : 'user', content: String(h.text || '').slice(0, 600) })), { role: 'user', content: q }];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.SAKA_MODEL || 'claude-haiku-5-5', max_tokens: 500, system, messages }),
    });
    if (!r.ok) return null;
    const data = await r.json();
    const text = (data.content || []).map(c => c.text || '').join('');
    const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    const byId = new Map(listings.map(l => [l.id, l]));
    const picked = (json.ids || []).map(id => byId.get(id)).filter(Boolean);
    return { ...base, reply: String(json.reply || base.reply).slice(0, 800), results: picked.length ? picked : base.results, ai: true };
  } catch { return null; } finally { clearTimeout(timer); }
}

module.exports = { parse, search, withClaude, typeOf };
