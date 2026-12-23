// The dashboard, archived projections and the PAL pool all use this same model.
// Monthly midpoints, November–April, in cm. The Mottaret valley series is the
// Météo-France Vanoise model at 1,800 m (map label 1,750 m), winters 2006–26.
export const profiles = {
  'val-thorens': [[10, 66, 86, 136, 146, 126], [47, 116, 130, 190, 210, 193]],
  'les-menuires': [[6, 42, 56, 95, 95, 59], [21, 88, 106, 165, 180, 168]],
  meribel: [[0, 33, 59, 90, 87, 42.5], [26, 85, 95, 149, 160, 152]],
  courchevel: [[6, 46, 63, 119, 125, 92], [26, 87, 96, 147, 160, 164]],
};

const stations = {
  'val-thorens': [/^Val Thorens$/i, /^Cime Caron$/i],
  'les-menuires': [/^Les Menuires$/i, /^Pointe de la Masse$/i],
  meribel: [/^Méribel-Mottaret Centre$/i, /^Mont Vallon$/i],
  courchevel: [/^Courchevel(?: 1850)?$/i, /^(?:La )?Saulire$/i],
};

export const elevations = {
  'val-thorens': [2300, 3200],
  'les-menuires': [1850, 2800],
  meribel: [1800, 2952],
  courchevel: [1850, 2700],
};

const DAY = 86400000;
export const seasonStart = '2026-11-15';
export const seasonEnd = '2027-04-15';
const anchors = [seasonStart, '2026-12-15', '2027-01-15', '2027-02-15', '2027-03-15', seasonEnd]
  .map(date => Date.parse(date) / DAY);
const validCm = cm => Number.isFinite(cm) && cm >= 0 && cm <= 1500;

export function projectionValid(m, slug, slot, today) {
  if (!m || m.retained || m.date !== today || !validCm(m.cm) ||
      m.elevation !== elevations[slug]?.[slot] || !stations[slug]?.[slot]?.test(m.station)) return false;
  // Only the specified Mottaret point is comparable to the valley profile.
  if (slug === 'meribel' && slot === 0) return m.source === 'Lumiplan';
  return m.comparable === true && (m.source === 'Les 3 Vallées' || (slug === 'meribel' && m.source === 'Lumiplan'));
}

function seasonal(profile, day) {
  const i = anchors.findIndex(anchor => anchor >= day);
  if (!profile || i < 0 || day < anchors[0] || !Number.isFinite(profile[i])) return null;
  if (day === anchors[i]) return profile[i];
  if (!Number.isFinite(profile[i - 1])) return null;
  return profile[i - 1] + (profile[i] - profile[i - 1]) * (day - anchors[i - 1]) / (anchors[i] - anchors[i - 1]);
}

export function usableWeather(w) {
  return w && [w.min, w.max, w.snow, w.rain].every(Number.isFinite) &&
    w.min >= -90 && w.min <= w.max && w.max <= 60 &&
    w.snow >= 0 && w.snow <= 500 && w.rain >= 0 && w.rain <= 1000;
}

// Prepare just one weather trajectory per station when archiving a whole day.
// The first row is today. Its snowfall can already be in the observation.
export function projectionAt(place, slot, today) {
  const m = place.measurements?.[slot];
  const cm = place.measurements ? m?.cm : place.now?.[slot];
  const current = validCm(cm) ? cm : null;
  const profile = (place.base ?? profiles[place.slug])?.[slot];
  const start = Date.parse(today) / DAY;
  const normal = seasonal(profile, start);
  const history = normal === null ? null : Math.round(normal);
  const valid = projectionValid(m, place.slug, slot, today);
  const weather = place.wx?.[slot];
  const days = [{ depth: current, added: 0, loss: 0 }];
  for (let k = 1; valid && k <= 7 && weather?.[0]?.date === today; k++) {
    const w = weather[k];
    if (!usableWeather(w) || w.date !== new Date((start + k) * DAY).toISOString().slice(0, 10)) break;
    const previous = days[k - 1];
    const fresh = 0.75 * w.snow;
    const melt = 0.7 * Math.max(0, (w.max + w.min) / 2) + 0.12 * Math.max(0, w.max) + 0.05 * w.rain;
    const reduction = Math.min(previous.depth + fresh, melt);
    days.push({
      depth: previous.depth + fresh - reduction,
      added: previous.added + fresh,
      loss: previous.loss + reduction,
    });
  }
  return n => {
    const goal = Number.isInteger(n) && n >= 0 ? seasonal(profile, start + n) : null;
    const reference = goal === null ? null : Math.round(goal);
    const near = Math.min(n, 7);
    const ordinary = seasonal(profile, start + near);
    const reason = goal === null || normal === null || ordinary === null ? 'date'
      : !valid ? 'measurement' : !days[near] ? 'weather' : null;
    if (reason) return {
      current, history, reference, reason, weatherDays: 0, estimate: null, neutral: null,
      anchor: null, added: null, loss: null, ordinary: null, remain: null,
    };
    const { depth, added, loss } = days[near];
    const diff = depth - ordinary;
    const left = n - near;
    // Chosen scenario parameters, not probabilities. Only the optimistic
    // scenario keeps a positive snow surplus longer than a deficit.
    const remain = diff * 2 ** (-left / (diff > 0 ? 90 : 45));
    const round = x => Math.max(0, n > 7 ? Math.round(x / 5) * 5 : Math.round(x));
    return {
      current, history, reference, reason, weatherDays: near,
      estimate: n === 0 ? current : round(n <= 7 ? depth : goal + remain),
      neutral: n === 0 ? current : round(n <= 7 ? depth : goal + diff * 2 ** (-left / 45)),
      anchor: Math.round(depth), added, loss, ordinary, remain,
    };
  };
}

export function estimate(place, slot, n, today) {
  return projectionAt(place, slot, today)(n);
}
