// Color normalizer: maps a real manufacturer paint name to one of the base
// colors a Want can pick (black, white, gray, silver, red, blue, green,
// brown, tan, gold, orange). Returns null when it genuinely can't tell —
// a null never matches a Want that specifies colors, so an unknown paint
// name fails closed instead of matching the wrong color.
//
// Why this exists: every brand names the same color differently — "Summit
// White", "Onyx Black", "Satin Steel Metallic", "Iridescent Pearl Tricoat".
// Louis's rule: if the name says the color anywhere in it ("blah blah
// white"), it is white; names that don't contain the color word at all
// still have to land on the right base color.
//
// Order matters:
//   1. Exact alias lookup on the cleaned name — this runs BEFORE the word
//      match, so a name carrying two base words lands right ("Blue Ridge
//      Gray" is gray, not blue; "Midnight Sky" is blue, not black).
//   2. Word match — a base color as a whole word, or a word ending in it
//      ("Summit White" -> white, "Quicksilver" -> silver, "Onyx Black" ->
//      black). This is the old behavior, kept.
//   3. Single-word fallback — a bare word like "Pearl" or "Midnight".
//   4. null.
//
// Cleaning first: two-tone names ("Billet Silver / Diamond Black") keep
// only the first segment — the main body color; "X with Black Roof"
// drops the roof; finish words (metallic, pearl, clear-coat, tintcoat,
// tricoat) are stripped from the end before the alias lookup, so the map
// keys are the short form ("satin steel", not "satin steel metallic").
//
// To add a name: add one line to ALIASES with the short form (finish
// words stripped, lowercase) and the base color. If you can't verify what
// color a name really is, leave it out — null is honest, a wrong guess
// notifies the wrong dealers.
const BASE_COLORS = ['black', 'white', 'gray', 'silver', 'red', 'blue', 'green', 'brown', 'tan', 'gold', 'orange'];

// Words that describe the finish, not the color — stripped from the end of
// a name before the alias lookup. "Pearl" is here too: "Wind Chill Pearl"
// looks up as "wind chill", and a bare "Pearl" is caught by step 3.
const FINISH_WORDS = new Set(['metallic', 'pearl', 'pearlcoat', 'clearcoat', 'tintcoat', 'tricoat', 'matte', 'coat', 'clear']);

// Verified against real OEM palettes (GMC/Chevrolet, Ford, Ram, Toyota,
// Nissan, Jeep, Honda, recent model years). Every entry below is a name
// whose hue was confirmed from a dealer/OEM color list — names that only
// appeared in one place with no hue given were left out on purpose.
const ALIASES = {
  // --- GMC / Chevrolet ---
  'satin steel': 'gray',      // Satin Steel Metallic — Silverado/Sierra gray
  'iridescent': 'white',      // Iridescent Pearl Tricoat — Silverado white
  'quicksilver': 'silver',    // Quicksilver Metallic
  'sterling': 'gray',         // Sterling Metallic — light gray (Sterling Gray hits word match)
  'titanium rush': 'gray',    // dark metallic gray-black
  'downpour': 'blue',         // deep blue
  'dark ash': 'gray',         // Dark Ash Metallic
  'sand dune': 'tan',         // Sand Dune Metallic
  'harvest bronze': 'brown',  // Harvest Bronze Metallic
  'deep bronze': 'brown',     // Deep Bronze Metallic
  'carbon flash': 'black',    // Carbon Flash Metallic
  'midnight': 'black',        // bare "Midnight" — Midnight Black hits word match;
                              // Midnight Amethyst is purple and stays null
  'granite crystal': 'gray',  // Granite Crystal Metallic — Ram/Jeep dark gray

  // --- Ford ---
  'desert sand': 'tan',
  'darkened bronze': 'brown', // Darkened Bronze Metallic
  'avalanche': 'gray',        // Avalanche Gray
  'area 51': 'blue',          // light blue
  'lead foot': 'gray',        // Lead Foot Gray

  // --- Ram ---
  'river rock': 'gray',       // River Rock
  'harvest sunrise': 'orange',
  'ivory': 'white',           // bare "Ivory" — Ivory White hits word match

  // --- Toyota ---
  'ice cap': 'white',         // Ice Cap — standard bright white
  'wind chill': 'white',      // Wind Chill Pearl
  'lunar rock': 'gray',
  'blueprint': 'blue',        // Blueprint — dark blue
  'underground': 'gray',      // dark gunmetal gray
  'mudbath': 'brown',         // flat earthy brown (also written "Mud Bath")
  'bronze oxide': 'brown',    // metallic olive-brown
  'solar octane': 'orange',   // bright metallic orange
  'quicksand': 'tan',         // also sold as Beige
  'pyrite mica': 'brown',     // also sold as Bronze
  'ruby flare': 'red',        // Ruby Flare Pearl

  // --- Nissan ---
  'gun': 'gray',              // Gun Metallic — dark gray
  'bluestone': 'blue',        // Bluestone Pearl
  'baja storm': 'tan',        // Baja Storm Metallic — sandy tan
  'scarlet ember': 'red',     // Scarlet Ember Tintcoat
  'midnight pine': 'green',   // Midnight Pine Pearl — dark green
  'blue ridge gray': 'gray',  // Blue Ridge Gray Pearl — gray, not blue
  'deep scarlet': 'red',      // Deep Scarlet Pearl

  // --- Jeep ---
  'anvil': 'gray',            // Anvil — gray
  'silver zynith': 'silver',
  'midnight sky': 'blue',     // dark blue
  'ember': 'orange',          // Ember Pearl-Coat — copper-orange
  'rocky mountain': 'green',  // Rocky Mountain Pearl-Coat — dark green
  'earl': 'gray',             // Earl — gray
  'joose': 'orange',          // Joose — orange
  'mojito': 'green',          // Mojito! — bright green
  'punkn': 'orange',          // Punk'n Metallic — orange
  'bikini': 'blue',           // Bikini Pearl — teal blue
  'snazzberry': 'red',        // deep red
  'gobi': 'tan',              // Gobi — tan/khaki

  // --- Honda ---
  'modern steel': 'gray',     // Modern Steel Metallic
  'pacific pewter': 'gray',   // Pacific Pewter Metallic
  'forest mist': 'green',     // Forest Mist Metallic — pale green
  'deep ocean': 'blue',       // Deep Ocean Pearl — dark blue
  'steel sapphire': 'blue',   // Steel Sapphire Metallic

  // --- Generic single words (only match when the whole name is that word) ---
  'pearl': 'white',           // bare "Pearl" — pearlescent white
  'beige': 'tan',
  'khaki': 'tan',
  'maroon': 'red',
  'burgundy': 'red',
  'crimson': 'red',
  'olive': 'green',
  'bronze': 'brown',
  'graphite': 'gray',
  'charcoal': 'gray',
  'slate': 'gray',
  'ash': 'gray',
  'steel': 'gray',
  'granite': 'gray',
  'pewter': 'gray',
  'flint': 'gray',
};

function normalizeColor(name) {
  if (!name || typeof name !== 'string') return null;

  // Two-tone: the main body color is listed first ("Billet Silver / ...").
  // "X with Black Roof": the roof is not the body color.
  let s = name.toLowerCase().replace(/'/g, '').trim();
  s = s.split('/')[0];
  s = s.split(' with ')[0];
  const tokens = s.split(/[^a-z0-9]+/).filter(Boolean);
  if (!tokens.length) return null;

  // Strip finish words from the end: "satin steel metallic" -> "satin steel".
  const stripped = [...tokens];
  while (stripped.length && FINISH_WORDS.has(stripped[stripped.length - 1])) stripped.pop();
  const key = stripped.join(' ');

  // 1. Exact alias lookup on the cleaned name.
  if (key && ALIASES[key]) return ALIASES[key];

  // 2. Word match on the cleaned name: a base color as a whole word, or a
  // word ending in it ("quicksilver" -> silver, "evergreen" -> green).
  for (const token of stripped) {
    for (const base of BASE_COLORS) {
      if (token === base || token.endsWith(base)) return base;
    }
  }

  // 3. Single-word fallback on the raw name ("Pearl" -> white). Only when
  // the whole name is one word, so "Midnight Amethyst" (purple) never
  // falls through to "Midnight" -> black.
  if (tokens.length === 1 && ALIASES[tokens[0]]) return ALIASES[tokens[0]];

  return null;
}

module.exports = { BASE_COLORS, ALIASES, normalizeColor };
