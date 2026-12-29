import type {
  CameraBookmark,
  CargoType,
  InitialConsistDef,
  InterlockingMode,
  SceneryItem,
  SignalSystemId,
  TrackEdge,
  TrackNode,
  TrackworkDimensions,
  TrackType,
  TrafficProfile,
  UpgradeId,
  UpgradeState,
  Vec2,
  YardIndustryConfig,
} from '../../src/core/types';

export interface OsmTags {
  [key: string]: string | undefined;
}

export interface OsmNode {
  type: 'node';
  id: number;
  lat: number;
  lon: number;
  tags?: OsmTags;
}

export interface OsmWay {
  type: 'way';
  id: number;
  nodes: number[];
  tags?: OsmTags;
}

export interface OsmRelationMember {
  type: 'node' | 'way' | 'relation' | string;
  ref: number;
  role: string;
}

export interface OsmRelation {
  type: 'relation';
  id: number;
  members: OsmRelationMember[];
  tags?: OsmTags;
}

export type OsmElement = OsmNode | OsmWay | OsmRelation | { type: string; id: number; tags?: OsmTags };

export interface OsmRawData {
  elements: OsmElement[];
}

export interface PortalRule {
  osmNodeId: number;
  label: string;
  direction: 'west' | 'east';
  role: 'inbound' | 'outbound' | 'bidirectional';
  trimLengthM?: number;
}

export interface EdgeRule {
  id: string;
  match?: {
    osmWayIds?: number[];
    namePattern?: RegExp;
    midXRange?: [number, number];
    midYRange?: [number, number];
    minLengthM?: number;
    maxLengthM?: number;
    requireDeadEnd?: boolean;
    requireService?: string[];
  };
  trackType?: TrackType;
  maxSpeedMps?: number;
  maxSpeedKmh?: number;
  platformCargoTypes?: CargoType[];
  codePrefix?: string;
  label?: string;
  maxMatches?: number;
}

export interface BuiltEdgeInfo {
  edge: TrackEdge;
  length: number;
  mid: Vec2;
  osmWayIds: number[];
  osmNames: string[];
  osmService?: string;
  osmUsage?: string;
  isDeadEndFrom: boolean;
  isDeadEndTo: boolean;
  isPortalFrom: boolean;
  isPortalTo: boolean;
}

export interface ProjectionHelper {
  projectAndRotate: (lat: number, lon: number) => Vec2;
  rotationDeg: number;
}

export interface DynamicExtrasContext {
  edges: BuiltEdgeInfo[];
  nodes: TrackNode[];
  rawNodes: Map<number, OsmNode>;
  rawWays: OsmWay[];
  platforms: OsmWay[];
  proj: ProjectionHelper;
}

export interface DynamicExtrasResult {
  scenery?: SceneryItem[];
  industryConfig?: YardIndustryConfig;
  initialConsists?: InitialConsistDef[];
  cameraBookmarks?: CameraBookmark[];
}

export interface StationProfile {
  trackwork?: Partial<TrackworkDimensions> & { profile?: string };
  id: string;
  name: string;
  description: string;
  version: string;
  signalSystem: SignalSystemId;
  originLat: number;
  originLon: number;
  rotationDeg: number | 'auto';
  initialFunds?: number;
  initialInterlockingMode?: InterlockingMode;
  initialUpgrades?: UpgradeId[] | Partial<UpgradeState>;
  cameraBookmarks?: CameraBookmark[];
  trafficProfile?: TrafficProfile;
  excludeOperators?: RegExp[];
  excludeGauges?: string[];
  excludeNamePatterns?: RegExp[];
  seedOsmNodeId?: number;
  portalTrimMarginM?: number;
  preserveBranches?: number[]; // OSM endpoint node IDs to keep untrimmed
  portals?: PortalRule[];
  edgeRules?: EdgeRule[];
  signalConfig?: {
    minYardSignalLengthM?: number;
    branchThroatMinLengthM?: number;
  };
  autoBlockSubdivision?: {
    enabled?: boolean;
    thresholdM?: number;
    targetBlockM?: number;
    minSegmentM?: number;
    eligibleTrackTypes?: TrackType[];
  };
  smoothGeometry?: {
    enabled?: boolean;
    minCurvatureRadiusM?: number;
    maxClearanceShrinkM?: number;
    straightMaxDevM?: number;
    straightMaxDeflectionDeg?: number;
  };
  /** Optional hook to dynamically assign scenery, industryConfig & initialConsists from converted edges. */
  buildDynamicExtras?: (ctx: DynamicExtrasContext) => DynamicExtrasResult;
}

export interface BasemapStats {
  waterPolygons: number;
  waterways: number;
  landusePolygons: number;
  roads: number;
  buildings: number;
  tanksAndSilos: number;
}

export interface BlockSubdivisionItem {
  originalCode: string;
  originalLengthM: number;
  parts: number;
  subCodes: string[];
  maxSubLengthM: number;
}

export interface BlockSubdivisionStats {
  subdividedEdges: BlockSubdivisionItem[];
  maxEligibleLenBeforeM: number;
  maxEligibleLenAfterM: number;
  addedBlockSignals: number;
}

export interface SmoothReportStats {
  smoothedEdges: number;
  cubicEdges: number;
  smoothedNodes: number;
  smoothedTurnouts: number;
  curvatureBackoffs: number;
  clearanceBackoffs: number;
  turnoutBackoffs: number;
  avgKinkBeforeDeg: number;
  avgKinkAfterDeg: number;
  maxKinkBeforeDeg: number;
  maxKinkAfterDeg: number;
  allTurnoutsValid: boolean;
}

export interface ConversionReport {
  mapId: string;
  nodes: number;
  edges: number;
  switches: number;
  crossings: number;
  portals: number;
  buffers: number;
  signals: number;
  platforms: number;
  skippedSignals: number;
  totalTrackKm: number;
  northAngleDeg: number;
  bounds: { widthM: number; heightM: number };
  basemapStats?: BasemapStats;
  blockSubdivision?: BlockSubdivisionStats;
  smoothStats?: SmoothReportStats;
  warnings: string[];
}
