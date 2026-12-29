// Kodak 5200 Warm Low-Saturation Film Color Palette

export const PALETTE = {
  // Ground & terrain
  bgGrass: '#A9A28E',
  bgGrassAlt: '#9C9681',
  scrubGreen: '#7C826E',
  ballastPad: '#B5AB9B',
  ballastShoulder: '#968D7E',
  ballastDark: '#7F776A',
  concrete: '#C7BEB0',
  concreteEdge: '#8E8577',
  platformDeck: '#AFA595',
  roofSlate: '#6D655B',
  roofHighlight: '#857C70',
  roofWarm: '#8C624D',
  coalPile: '#45403B',
  coalHighlight: '#5A534C',

  // Trackwork
  tieWood: '#6B5B4B',
  tieShadow: '#4E4135',
  railSteel: '#4B4A48',
  railHighlight: '#7C7A75',
  machinedFace: '#cfc6b2',
  railWeb: '#403d38',
  railCap: '#938d81',
  bearer: '#675746',
  chair: '#544e43',
  tongue: '#dad1bc',
  bufferRed: '#8E4739',
  bufferFrame: '#4B453F',

  // Vehicles (weathered industrial hues)
  rustRed: '#9E4B3B',
  fadedOlive: '#5F6E57',
  ochreYellow: '#C49347',
  steelBlue: '#596B78',
  creamWhite: '#D9D2C5',
  chassisDark: '#3A3733',
  couplerMetal: '#524D47',
  shadowWarm: 'rgba(42, 33, 24, 0.34)',

  // High-contrast operational readouts (readable over film grade)
  signalHousing: '#2E2B28',
  signalRed: '#D94A38',
  signalGreen: '#55A86E',
  signalYellow: '#D9A742',
  signalWhite: '#EAE5DA',
  routeAmber: '#D99B3C',
  routeReverse: '#5B8EA8',
  routeExternal: '#4E8A87',
  routeExternalBright: '#78B2AD',
  occupiedCoral: 'rgba(186, 86, 66, 0.55)',
  switchStraight: '#658A63',
  switchDiverging: '#C88E3F',
  switchMoving: '#D95D43',
  selectionCream: '#F2E7CE',

  // Ink / labels
  inkDark: '#2F2B26',
  inkMuted: '#5C5449',
  labelBg: 'rgba(46, 41, 35, 0.72)',
  labelText: '#ECE5D8',
} as const;

export const STANDARD_GAUGE_M = 1.435;
export const DETAIL_RAIL_WIDTH_M = 0.12; // legacy clearance envelope for 1A placement and LOD
export const OVERVIEW_RAIL_WIDTH_M = 0.28; // crisp overview rail width
export const DETAIL_RAIL_HIGHLIGHT_WIDTH_M = 0.04;
export const GUARD_RAIL_WIDTH_M = 0.10;
export const FLANGEWAY_GAP_M = 0.06; // legacy geometry summary, not the machining clearance
export const FROG_CENTER_OFFSET_M = DETAIL_RAIL_WIDTH_M + FLANGEWAY_GAP_M; // 0.18 m center-to-center
export const TURNOUT_DETAIL_ZOOM = 7.0;

/** Smooth linear LOD transition from overview rail width (0.28m) to 1:1 detail width (0.12m). */
export function getLodRailWidth(zoom: number): number {
  if (zoom <= 3.5) return OVERVIEW_RAIL_WIDTH_M;
  if (zoom >= TURNOUT_DETAIL_ZOOM) return DETAIL_RAIL_WIDTH_M;
  const t = (zoom - 3.5) / (TURNOUT_DETAIL_ZOOM - 3.5);
  return OVERVIEW_RAIL_WIDTH_M + (DETAIL_RAIL_WIDTH_M - OVERVIEW_RAIL_WIDTH_M) * t;
}
