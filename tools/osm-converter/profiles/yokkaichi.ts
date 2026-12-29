import type {
  InitialConsistDef,
  SceneryItem,
  YardIndustryConfig,
} from '../../../src/core/types';
import type { DynamicExtrasContext, StationProfile } from '../types';
import { getRollingStockPreset } from '../../../src/rolling-stock/catalog';
import { compileEdge, sampleEdge } from '../../../src/core/geometry';

const SUEHIRO_BRIDGE_WAY_IDS = new Set([510043295, 1448160886, 1448160887]);
const JR_PLATFORM_WAY_ID = 240932944;

export const yokkaichiProfile: StationProfile = {
  id: 'yokkaichi_jr_yard_v1',
  name: 'JR 四日市站 · 全站实景',
  description:
    '基于 OpenStreetMap 真实数据转换的日本 JR 关西本线四日市站及港口/炼油专用线枢纽。客货混跑、左侧 JP 信号制式，包含末広橋梁可动铁桥、コスモ石油专用线与太平洋水泥港线。',
  version: '1.0.0',
  signalSystem: 'JP',
  trackwork: { profile: 'JP-1067' },
  // Centered on JR Yokkaichi Station (34.96302, 136.63027)
  originLat: 34.96302,
  originLon: 136.63027,
  // Rotated clockwise +61.75 deg so Kansai Main Line runs horizontally left(SW) -> right(NE)
  rotationDeg: 61.75,
  initialFunds: 65000,
  initialInterlockingMode: 'stage2_interlocking',
  initialUpgrades: {
    electricSwitches: true,
    arsAutoRouting: true,
    p3ContainerUnlocked: true,
    p3HazmatUnlocked: true,
  },
  trafficProfile: {
    mode: 'mixed_corridor',
    allowPassengerThrough: true,
    clockface: 'kansai',
    firstServiceSec: 210,
    throughTrainIntervalSec: 360,
  },
  // Filter out elevated Kintetsu Nagoya Line (1435mm) and any narrow-gauge 762mm lines
  excludeOperators: [/近畿日本鉄道|近鉄|Kintetsu/i],
  excludeGauges: ['1435', '762'],
  excludeNamePatterns: [/近畿日本鉄道|近鉄|Kintetsu/i],
  seedOsmNodeId: 2485903852,
  portalTrimMarginM: 220,
  // Keep full Yokkaichi Port branch & Suehiro movable bridge down to its real buffer stop
  preserveBranches: [2486195944],
  signalConfig: {
    minYardSignalLengthM: 280,
    branchThroatMinLengthM: 380,
  },
  autoBlockSubdivision: {
    enabled: true,
    thresholdM: 220,
    targetBlockM: 200,
    minSegmentM: 80,
    eligibleTrackTypes: ['mainline', 'lead'],
  },
  smoothGeometry: {
    enabled: true,
    minCurvatureRadiusM: 35,
    maxClearanceShrinkM: 0.35,
  },
  portals: [
    // North Nagoya double track (left-hand JP running: y-top track = outbound, y-bottom = inbound)
    {
      osmNodeId: 2485903888,
      label: '名古屋上行',
      direction: 'east',
      role: 'outbound',
      trimLengthM: 280,
    },
    {
      osmNodeId: 2485903887,
      label: '名古屋下行',
      direction: 'east',
      role: 'inbound',
      trimLengthM: 280,
    },
    // SW Kansai Main Line
    {
      osmNodeId: 5940772460,
      label: '南四日市・龟山',
      direction: 'west',
      role: 'bidirectional',
      trimLengthM: 200,
    },
    // SW Shiohama Freight Branch
    {
      osmNodeId: 2486196055,
      label: '塩浜货物支线',
      direction: 'west',
      role: 'bidirectional',
      trimLengthM: 200,
    },
  ],
  edgeRules: [
    // Cosmo Oil loading sidings (upper-right zone in rotated coords)
    {
      id: 'cosmo_oil_platform',
      match: {
        midXRange: [650, 920],
        midYRange: [55, 195],
        minLengthM: 140,
        requireDeadEnd: true,
      },
      trackType: 'platform',
      maxSpeedMps: 5.5,
      platformCargoTypes: ['fuel'],
      codePrefix: 'OIL',
      label: 'コスモ石油装油线',
      maxMatches: 2,
    },
    // Taiheiyo Cement port sidings (beyond Suehiro movable bridge)
    {
      id: 'cement_port_platform',
      match: {
        midXRange: [-600, -40],
        midYRange: [740, 940],
        minLengthM: 130,
      },
      trackType: 'platform',
      maxSpeedMps: 5.5,
      platformCargoTypes: ['cement', 'ore', 'coal'],
      codePrefix: 'CEM',
      label: '太平洋水泥装卸线',
      maxMatches: 2,
    },
    // Central JR Freight container / general cargo handling sidings
    {
      id: 'jr_freight_platform',
      match: {
        midXRange: [-280, 40],
        midYRange: [60, 145],
        minLengthM: 165,
        requireDeadEnd: true,
      },
      trackType: 'platform',
      maxSpeedMps: 6.0,
      platformCargoTypes: ['container', 'general'],
      codePrefix: 'FT',
      label: 'JR货物站台',
      maxMatches: 2,
    },
    // Kansai Main Line & Shiohama branch MUST match before regional midX/midY lead catch-alls!
    {
      id: 'kansai_main',
      match: { namePattern: /JR関西本線/, minLengthM: 100 },
      trackType: 'mainline',
      maxSpeedMps: 18.0,
      codePrefix: 'M',
    },
    {
      id: 'shiohama_branch',
      match: { namePattern: /関西本線貨物支線/ },
      trackType: 'mainline',
      maxSpeedKmh: 55,
      codePrefix: 'SH',
    },
    // Named industrial branch & port connector leads (NEVER yard arrival/departure tracks!)
    {
      id: 'port_branch',
      match: { namePattern: /四日市港線|末広橋梁/ },
      trackType: 'lead',
      maxSpeedKmh: 45,
      codePrefix: 'PT',
    },
    {
      id: 'cosmo_spur',
      match: { namePattern: /コスモ石油/ },
      trackType: 'lead',
      maxSpeedKmh: 35,
      codePrefix: 'CS',
    },
    {
      id: 'cement_spur',
      match: { namePattern: /太平洋セメント/ },
      trackType: 'lead',
      maxSpeedKmh: 45,
      codePrefix: 'CM',
    },
    // Non-platform sidings inside Cosmo Oil refinery zone -> unsignaled industrial lead
    {
      id: 'cosmo_internal_leads',
      match: { midXRange: [420, 1200] },
      trackType: 'lead',
      maxSpeedKmh: 35,
      codePrefix: 'CS',
    },
    // Non-platform sidings inside Port / Taiheiyo Cement zone -> unsignaled industrial lead
    {
      id: 'port_internal_leads',
      match: { midYRange: [220, 1600] },
      trackType: 'lead',
      maxSpeedKmh: 35,
      codePrefix: 'PT',
    },
    // Main JR Yokkaichi station arrival/departure & freight yard sidings
    {
      id: 'main_yard_tracks',
      match: {
        midXRange: [-380, 280],
        midYRange: [-35, 145],
        minLengthM: 120,
      },
      trackType: 'yard',
      maxSpeedMps: 8.5,
      codePrefix: 'Y',
    },
    // Very short connector crossovers
    {
      id: 'short_connectors',
      match: { maxLengthM: 32 },
      trackType: 'lead',
      maxSpeedKmh: 35,
      codePrefix: 'L',
    },
  ],

  buildDynamicExtras(ctx: DynamicExtrasContext) {
    const scenery: SceneryItem[] = [];
    const { edges, rawNodes, proj } = ctx;

    // 1. JR Yokkaichi passenger platform (from OSM way 240932944)
    const platWay = ctx.platforms.find((w) => w.id === JR_PLATFORM_WAY_ID);
    // The two running lines bordering the passenger island are split
    // into blocks. Only flag blocks adjacent to the surveyed platform.
    if (platWay) {
      const pts = platWay.nodes.flatMap((id) => {
        const p = rawNodes.get(id);
        return p ? [proj.projectAndRotate(p.lat, p.lon)] : [];
      });
      const nodes = new Map(ctx.nodes.map((n) => [n.id, n]));
      const xs = pts.map((p) => p.x);
      for (const { edge, osmWayIds } of edges) {
        if (edge.trackType !== 'mainline' || !osmWayIds.some((id) => id === 24459265 || id === 240893676)) continue;
        const line = compileEdge(edge, nodes);
        if (line.bbox.maxX > Math.min(...xs) && line.bbox.minX < Math.max(...xs)) edge.passengerPlatform = true;
      }
    }
    const jpCenter = proj.projectAndRotate(34.96241, 136.63000);
    scenery.push({
      id: 'sc_jr_passenger_plat',
      kind: 'platform',
      x: Math.round(jpCenter.x - 105),
      y: Math.round(jpCenter.y - 6),
      w: 210,
      h: 7,
      text: 'JR 四日市駅 旅客ホーム',
    });

    // 2. Suehiro Movable Bridge deck marker (aligned on real OSM bridge=movable ways; canal comes from real OSM basemap)
    const bridgeNodes: Array<{ x: number; y: number }> = [];
    for (const w of ctx.rawWays) {
      if (!SUEHIRO_BRIDGE_WAY_IDS.has(w.id)) continue;
      for (const nid of w.nodes) {
        const rn = rawNodes.get(nid);
        if (rn) bridgeNodes.push(proj.projectAndRotate(rn.lat, rn.lon));
      }
    }
    // Split blocks inherit all way IDs from the parent. Match the actual
    // projected deck points to the smoothed track, including its two approaches.
    if (!bridgeNodes.length) throw new Error('末広橋梁 OSM 节点缺失');
    const nodeMap = new Map(ctx.nodes.map((n) => [n.id, n]));
    const matched = new Set<number>();
    for (const { edge, osmWayIds } of edges) {
      if (!osmWayIds.some((id) => SUEHIRO_BRIDGE_WAY_IDS.has(id))) continue;
      const comp = compileEdge(edge, nodeMap);
      for (let s = 0; s <= Math.ceil(comp.length); s++) {
        const point = sampleEdge(comp, s);
        bridgeNodes.forEach((node, i) => {
          if (Math.hypot(point.x - node.x, point.y - node.y) <= 5) {
            matched.add(i);
            edge.maxSpeedKmh = 25;
            edge.maxSpeedMps = 25 / 3.6;
          }
        });
      }
    }
    if (matched.size !== bridgeNodes.length) throw new Error('末広橋梁限速未覆盖全部桥梁节点');
    const bridgeCenter = {
      x: bridgeNodes.reduce((s, p) => s + p.x, 0) / bridgeNodes.length,
      y: bridgeNodes.reduce((s, p) => s + p.y, 0) / bridgeNodes.length,
    };
    const bridgeAngle =
      bridgeNodes.length >= 2
        ? Math.atan2(
            bridgeNodes[bridgeNodes.length - 1].y - bridgeNodes[0].y,
            bridgeNodes[bridgeNodes.length - 1].x - bridgeNodes[0].x
          )
        : 0;

    scenery.push({
      id: 'sc_suehiro_bridge',
      kind: 'bridge_deck',
      x: Math.round(bridgeCenter.x),
      y: Math.round(bridgeCenter.y),
      w: 58,
      h: 7.5,
      angle: bridgeAngle,
      text: '末広橋梁（可動鉄橋）',
      fontSize: 4.5,
    });

    // 3. Clean non-overlapping regional text labels (tanks/silos/pads come from real OSM basemap!)
    const cosmo = proj.projectAndRotate(34.9685, 136.6358);
    const cem = proj.projectAndRotate(34.9565, 136.6356);
    scenery.push(
      {
        id: 'sc_cosmo_lbl',
        kind: 'label',
        x: Math.round(cosmo.x),
        y: Math.round(cosmo.y - 115),
        text: 'コスモ石油専用線 · 四日市製油所',
        fontSize: 10,
      },
      {
        id: 'sc_cem_lbl',
        kind: 'label',
        x: Math.round(cem.x - 10),
        y: Math.round(cem.y + 92),
        text: '四日市港 · 太平洋セメント',
        fontSize: 10,
      },
      {
        id: 'sc_yard_lbl',
        kind: 'label',
        x: -140,
        y: 185,
        text: 'JR 貨物 四日市 操車場',
        fontSize: 11,
      }
    );

    // Operational work limits in metres from the compiled edge origin.
    const spots: Record<string, [number, number, number, string]> = {
      FT1: [30, 202, 5, 'JR 货物四日市'],
      FT2: [32, 202, 5, 'JR 货物四日市'],
      OIL1: [44, 186, 6, 'コスモ石油'],
      OIL2: [44, 185, 6, 'コスモ石油'],
      CEM1: [40, 156, 5, '太平洋水泥'],
      CEM2: [44, 136, 4, '太平洋水泥'],
    };
    for (const { edge } of edges) {
      const spot = spots[edge.code];
      if (!spot) continue;
      const [spotMinS, spotMaxS, parallelCars, shipper] = spot;
      edge.spotting = { spotMinS, spotMaxS, parallelCars, shipper };
    }

    // 6. Wire Industry Chain dynamically from converted platform edges
    const cemPlat = edges.find((e) => e.edge.platformCargoTypes?.includes('ore'))?.edge.id;
    const oilPlat = edges.find((e) => e.edge.platformCargoTypes?.includes('fuel'))?.edge.id;
    const ftPlat = edges.find((e) => e.edge.platformCargoTypes?.includes('container'))?.edge.id;

    const depots: YardIndustryConfig['depots'] = [];
    const recipes: YardIndustryConfig['recipes'] = [];

    if (cemPlat) {
      depots.push({
        id: 'dep_cement_ore',
        label: '太平洋水泥 港区筒仓',
        platformEdgeId: cemPlat,
        cargoType: 'cement',
        role: 'raw_input',
        capacity: 240,
        initialStock: 100,
        passiveRatePerSec: -0.06,
      });
    }
    if (oilPlat) {
      depots.push({
        id: 'dep_cosmo_fuel',
        label: 'コスモ石油 储油',
        platformEdgeId: oilPlat,
        cargoType: 'fuel',
        role: 'logistics',
        capacity: 220,
        initialStock: 130,
        passiveRatePerSec: 0.05,
        requiresUpgrade: 'p3_hazmat',
      });
    }
    if (ftPlat) {
      depots.push(
        {
          id: 'dep_jrf_goods',
          label: 'JR货物 成品仓',
          platformEdgeId: ftPlat,
          cargoType: 'general',
          role: 'product_output',
          capacity: 240,
          initialStock: 80,
          passiveRatePerSec: 0,
        },
        {
          id: 'dep_jrf_container',
          label: 'JR货物 集装箱',
          platformEdgeId: ftPlat,
          cargoType: 'container',
          role: 'logistics',
          capacity: 200,
          initialStock: 90,
          passiveRatePerSec: 0.04,
          requiresUpgrade: 'p3_container',
        }
      );
    }

    if (cemPlat && ftPlat) {
      recipes.push({
        id: 'rec_cement_to_goods',
        label: '水泥港区分拨',
        inputs: [{ depotId: 'dep_cement_ore', amount: 15 }],
        outputs: [{ depotId: 'dep_jrf_goods', amount: 18 }],
        cycleSec: 45,
      });
    }

    const industryConfig: YardIndustryConfig = {
      depots,
      recipes,
      consistLengthLimit: { minCars: 3, maxCars: 10 },
    };

    // 7. Spawn 2 player diesel shunters cleanly (JP JNR DE10 vermilion livery)
    const usedEdges = new Set<string>();
    const pickClearYardEdge = (
      preferX: [number, number],
      preferY: [number, number],
      minLen = 120,
      allowLead = false
    ) => {
      const candidates = edges
        .filter(
          (e) =>
            !usedEdges.has(e.edge.id) &&
            (e.edge.trackType === 'yard' || (allowLead && e.edge.trackType === 'lead')) &&
            e.length >= minLen
        )
        .sort((a, b) => {
          const aIn =
            a.mid.x >= preferX[0] &&
            a.mid.x <= preferX[1] &&
            a.mid.y >= preferY[0] &&
            a.mid.y <= preferY[1]
              ? 0
              : 1;
          const bIn =
            b.mid.x >= preferX[0] &&
            b.mid.x <= preferX[1] &&
            b.mid.y >= preferY[0] &&
            b.mid.y <= preferY[1]
              ? 0
              : 1;
          return aIn - bIn || b.length - a.length;
        });
      const picked = candidates[0];
      if (picked) usedEdges.add(picked.edge.id);
      return picked;
    };

    const initialConsists: InitialConsistDef[] = [];
    const shunter = getRollingStockPreset('JP').shunter;
    const mainYardEdge = pickClearYardEdge([-260, 40], [30, 140], 150);
    if (mainYardEdge) {
      initialConsists.push({
        id: 'SHUNTER_DE10_1',
        name: 'DE10-1557 (主货场)',
        edgeId: mainYardEdge.edge.id,
        headS: Math.round(mainYardEdge.length * 0.55),
        dir: 1,
        maxSpeedMps: 7.2,
        accelMps2: 0.95,
        decelMps2: 1.45,
        vehicles: [
          {
            id: 'loco_de10_1557',
            code: 'DE10-1557',
            kind: 'shunter',
            modelId: shunter.modelId,
            length: shunter.length,
            width: shunter.width,
            color: '#C4533A',
            cargoType: 'none',
            cargoLoaded: false,
            isLocomotive: true,
          },
        ],
      });
    }

    const auxYardEdge = pickClearYardEdge([520, 880], [55, 200], 120, true);
    if (auxYardEdge) {
      initialConsists.push({
        id: 'SHUNTER_DE10_2',
        name: 'DE10-1725 (石油/港线)',
        edgeId: auxYardEdge.edge.id,
        headS: Math.round(auxYardEdge.length * 0.55),
        dir: 1,
        maxSpeedMps: 7.2,
        accelMps2: 0.95,
        decelMps2: 1.45,
        vehicles: [
          {
            id: 'loco_de10_1725',
            code: 'DE10-1725',
            kind: 'shunter',
            modelId: shunter.modelId,
            length: shunter.length,
            width: shunter.width,
            color: '#B84A39',
            cargoType: 'none',
            cargoLoaded: false,
            isLocomotive: true,
          },
        ],
      });
    }

    const cameraBookmarks = [
      {
        id: 'overview',
        label: '全站总览',
        center: { x: -40, y: 520 },
        zoom: 0.62,
      },
      {
        id: 'main_yard',
        label: 'JR主货场',
        center: { x: -120, y: 55 },
        zoom: 2.2,
      },
      {
        id: 'cosmo_oil',
        label: 'コスモ石油',
        center: { x: Math.round(cosmo.x - 40), y: Math.round(cosmo.y - 35) },
        zoom: 2.0,
      },
      {
        id: 'cement_port',
        label: '太平洋水泥港',
        center: { x: Math.round(cem.x - 160), y: Math.round(cem.y + 40) },
        zoom: 1.8,
      },
    ];

    return { scenery, industryConfig, initialConsists, cameraBookmarks };
  },
};
