import type { WaterParams } from '../types';

// How each water parameter is written, in one place so the Log's chips and form
// fields, the Parameters charts and the Compatibility warnings can't drift apart.
//
// `label` is the full wording. For ammonia, nitrite and nitrate the name comes
// first with the formula in brackets, because most hobbyists know those three by
// name and the other parameters (pH, GH, KH) by one term only. `short` is the
// formula alone, for places with little room. Compatibility's warnings still use
// the short form; whether they should get the names too is a separate small choice
// that hasn't been made, so that behavior is unchanged.
const WATER_PARAM_INFO: Record<keyof WaterParams, { label: string; short: string }> = {
  temperature: { label: 'Temp °F', short: 'Temp °F' },
  ph: { label: 'pH', short: 'pH' },
  gh: { label: 'GH', short: 'GH' },
  kh: { label: 'KH', short: 'KH' },
  tds: { label: 'TDS', short: 'TDS' },
  ammonia: { label: 'Ammonia (NH₃)', short: 'NH₃' },
  nitrite: { label: 'Nitrite (NO₂)', short: 'NO₂' },
  nitrate: { label: 'Nitrate (NO₃)', short: 'NO₃' },
  salinity: { label: 'Salinity (SG)', short: 'Salinity (SG)' },
};

// Takes any string because log entries are read back from user data, where a key
// this list doesn't know is shown as itself, as the Log always did.
export function waterParamFullLabel(key: string): string {
  return (WATER_PARAM_INFO as Record<string, { label: string } | undefined>)[key]?.label ?? key;
}

export function waterParamShortLabel(param: keyof WaterParams): string {
  return WATER_PARAM_INFO[param].short;
}
