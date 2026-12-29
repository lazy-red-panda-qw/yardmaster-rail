import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  RewindHistory,
  SimState,
  UpgradeId,
  acceptContract,
  abandonContract, getSpottingZones, inheritShippers,
  addLog,
  callMainlinePickup,
  cancelInterlockedRoute,
  cancelTasks,
  commandForceRerouteExternalTrain,
  commandGrantExternalClearance,
  commandRecallBlockedExternalLoco,
  commandRerouteExternalTrain,
  commandResetAllSignalsRed,
  commandThrowSwitch,
  commandToggleHoldSignal,
  commandToggleDerailer,
  commandToggleSignal,
  requestUncouple, setSecurement, isPowered,
  commandWreckCrane,
  computeAllGeometries,
  createNewGame,
  devAddFunds,
  devCompleteAllLoading,
  devDeleteConsist,
  devRefreshContracts,
  devSetInterlockingStage,
  devSpawnConsistOnEdge,
  devUnlockAllTech,
  emergencyStopConsist,
  enqueueTask,
  ensureConsistRoutePlanned,
  exportSaveJson,
  getCompiledEdges, isPassengerPlatform, isAutomaticBlock,
  getInterlockingStageNumber,
  getPlayerShunters,
  getSignalAspect,
  inheritTrackRules,
  initialDerailers,
  loadLastMapIdFromIndexedDB,
  parseMapJson,
  purchaseShunter,
  purchaseUpgrade,
  releaseIdleLockedRoutes,
  resolveSignalRole,
  resolveSignalVisual,
  restoreRuntimeSnapshot,
  retireShunter,
  serializeRuntimeSnapshot,
  setInterlockedRoute,
  setInterlockedRouteForConsist,
  setShunterZoneLabel,
  spawnTestThroughTrain,
  stepSimulation,
  sampleEdge,
  type PurchaseShunterParams,
  type RouteConflictInfo,
  type SignalSystemId,
  type Vec2,
} from './core';
import { YOKKAICHI_44, YOKKAICHI_51, siteId } from './core/yokkaichi';
import { startTrial } from './experiments/signals44';
import { localKey, sessionDatabase, signalTrialBuild, trialCase } from './ui/buildProfile';
import { YardAudio } from './audio/yardAudio';
import { ConflictHighlight, YardRenderer } from './renderer/yardRenderer';
import { HoverState, SelectionState } from './renderer/trackRenderer';
import { BuiltinMapOption, TopBar } from './ui/TopBar';
import { PickMode, ShunterPanel, selectableDestination, type ShuntingTab } from './ui/ShunterPanel';
import { RollawayAlert } from './ui/BrakePanel';
import type { KickPoint } from './ui/KickPanel';
import type { KickOverlay, Trip } from './core';
import { TimetableHorizonStrip } from './ui/TimetableHorizonStrip';
import { InspectorPanel, type InspectorTab } from './ui/InspectorPanel';
import { dispatchBoard, layoutKey, type DeskLayout } from './ui/dispatchBoard';
import { SignalTooltip } from './ui/SignalTooltip';
import { MapLibrary, SessionRequest, readMapSlot, writeMapSlot } from './ui/mapSessions';
import { MinimapWidget } from './ui/MinimapWidget';
import { ToastBanner, ToastMessage } from './ui/ToastBanner';

const UpgradeModal = React.lazy(() => import('./ui/UpgradeModal').then((m) => ({ default: m.UpgradeModal })));
const LocomotiveShopModal = React.lazy(() => import('./ui/LocomotiveShopModal').then((m) => ({ default: m.LocomotiveShopModal })));
const DevToolsDrawer = React.lazy(() => import('./ui/DevToolsDrawer').then((m) => ({ default: m.DevToolsDrawer })));

const BUILTIN_MAPS: BuiltinMapOption[] = [
  {
    id: 'oakridge_industrial_yard',
    label: '橡树岭支线 (入门 · CN)',
    url: '/maps/industrial_branch_yard.json',
  },
  {
    id: YOKKAICHI_44,
    label: 'JR 四日市站 · 44 架',
    url: '/maps/yokkaichi_signals44.json',
  },
  {
    id: YOKKAICHI_51,
    label: signalTrialBuild ? '四日市 · 51 架对照' : '四日市 · 51 架旧局',
    url: '/maps/yokkaichi_jr_yard.json',
  },
  {
    id: 'trackwork_proving_ground',
    label: '工务标准样板靶场',
    url: '/maps/trackwork_proving_ground.json',
  },
];
const DEFAULT_MAP_ID = BUILTIN_MAPS[0].id;
if (signalTrialBuild) {
  const title = trialCase ? {manual:'手排接发', reverse:'反向接车', blocked:'续排受阻'}[trialCase] : '四日市';
  document.title = 'Yardmaster · ' + title + ' · 44 架信号试验';
  const icon = document.createElement('link');
  icon.rel = 'icon';
  icon.href = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#edb663"/><text x="16" y="24" text-anchor="middle" font-family="sans-serif" font-size="22" font-weight="bold">44</text></svg>'
  );
  document.head.append(icon);
  BUILTIN_MAPS.find(m => m.id === YOKKAICHI_44)!.label = '44 架试验 · ' + title;
}

const NEW_MAPS = BUILTIN_MAPS.filter(m => m.id !== YOKKAICHI_51);
const library = new MapLibrary(BUILTIN_MAPS);
async function newBuiltinSession(id: string) {
  const map = await library.get(id);
  return trialCase && id === YOKKAICHI_44 ? startTrial(map, trialCase) : createNewGame(map);
}
const saveSession = (state: SimState) => writeMapSlot(state.map.id, library.encode(state));

async function updateSavedTrackRules(state: SimState): Promise<void> {
  const entry = BUILTIN_MAPS.find((m) => m.id === state.map.id);
  if (!entry) return;
  const needsRules = entry.id === DEFAULT_MAP_ID
    ? state.map.edges.some((e) => e.trackType === 'mainline' && e.allowSwitchback === undefined &&
        state.map.nodes.some((n) => n.kind === 'portal' && (n.id === e.fromNodeId || n.id === e.toNodeId)))
    : state.map.edges.some((e) => e.trackType === 'lead' && e.maxSpeedKmh === undefined) ||
      (siteId(state.map) === YOKKAICHI_51 && !state.map.edges.some((e) => e.passengerPlatform));
  const missingSpots = state.map.edges.some((e) => e.trackType === 'platform' && !e.spotting);
  const missingClock = !state.map.trafficProfile?.clockface && (entry.id === DEFAULT_MAP_ID || siteId(state.map) === YOKKAICHI_51);
  const missingGrades = !state.map.edges.some((e) => e.gradePermille !== undefined);
  if (!missingGrades && !missingClock && !missingSpots && !needsRules && state.map.facilities && state.map.nodes.every((n) => n.kind !== 'switch' || n.routes)) return;
  try {
    const previous = state.map;
    state.map = inheritTrackRules(previous, await library.get(entry.id));
    if (missingClock && state.map.trafficProfile?.clockface && state.nextThroughTrainSec <= state.simTimeSec) {
      state.nextThroughTrainSec = state.simTimeSec + (state.map.trafficProfile.throughTrainIntervalSec ?? 0);
    }
    inheritShippers(state, previous);
    state.derailers = { ...initialDerailers(state.map), ...state.derailers };
  } catch (err) {
    addLog(state, 'warn', `内置地图规则更新失败，继续使用存档内的线路规则。${String(err)}`);
  }
}

function quickSaveKey(mapId: string): string {
  return localKey(`yardmaster_quicksave_v1:${mapId}`);
}

export const App: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<YardRenderer | null>(null);
  const stateRef = useRef<SimState | null>(null);
  const selectionRef = useRef<SelectionState>({ kind: null, id: null });
  const hoverRef = useRef<HoverState>({ kind: null, id: null });
  const selectedConsistIdRef = useRef<string | null>(null);
  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });
  const routeOriginRef = useRef<string | null>(null);
  const [history] = useState(() => new RewindHistory());
  const [audio] = useState(() => new YardAudio(localKey('yardmaster_audio_v1')));
  useEffect(() => {
    window.addEventListener('pointerdown', audio.unlock, true);
    window.addEventListener('keydown', audio.unlock, true);
    document.addEventListener('visibilitychange', audio.silence);
    return () => {
      window.removeEventListener('pointerdown', audio.unlock, true);
      window.removeEventListener('keydown', audio.unlock, true);
      document.removeEventListener('visibilitychange', audio.silence);
      audio.dispose();
    };
  }, [audio]);
  const quickSaveRef = useRef<string | null>(null);

  const [, setUiTick] = useState(0);
  const [requests] = useState(() => new SessionRequest());
  const [hasLegacyYard, setHasLegacyYard] = useState(signalTrialBuild);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  const [showBlockOverlay, setShowBlockOverlay] = useState(false);
  const showBlockOverlayRef = useRef(false);
  showBlockOverlayRef.current = showBlockOverlay;
  const [signalRegionOverride, setSignalRegionOverride] = useState<SignalSystemId | null>(null);
  const signalRegionOverrideRef = useRef<SignalSystemId | null>(null);
  signalRegionOverrideRef.current = signalRegionOverride;
  const [selection, setSelection] = useState<SelectionState>({
    kind: null,
    id: null,
  });
  const [selectedConsistId, setSelectedConsistId] = useState<string | null>(null);
  const [shuntingTab, setShuntingTab] = useState<ShuntingTab>('couple');
  const [targetEdgeId, setTargetEdgeId] = useState('');
  const [pickMode, setPickMode] = useState<PickMode>({ active: false });
  const kickOverlay = useRef<KickOverlay | null>(null);
  const kickHover = useRef<KickPoint | null>(null);
  const onForecast = useCallback((p: KickOverlay | null) => { kickOverlay.current = p; }, []);
  const [pickedTarget, setPickedTarget] = useState<KickPoint | null>(
    null
  );
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [layout, setLayout] = useState<DeskLayout>(() => {
    try {
      return localStorage.getItem(localKey(layoutKey)) === 'bottom' ? 'bottom' : 'right';
    } catch (error) {
      console.warn('无法读取调度栏偏好', error);
      return 'right';
    }
  });
  const [tab, setTab] = useState<InspectorTab>('trains');
  const [tripId, setTripId] = useState<string | null>(null);
  const hoveredTrip = useRef<Trip | null>(null);
  const deskTrip = useRef<Trip | null>(null);
  const deskBlocker = useRef<string | undefined>(undefined);
  const resizePending = useRef(false);
  const selectTrip = (trip: Trip) => {
    setTripId(trip.tripId);
    setTab('trains');
    setRightCollapsed(false);
  };
  const [showUpgrades, setShowUpgrades] = useState(false);
  const showUpgradesRef = useRef(false);
  showUpgradesRef.current = showUpgrades;
  const [showLocoShop, setShowLocoShop] = useState(false);
  const showLocoShopRef = useRef(false);
  showLocoShopRef.current = showLocoShop;
  const [routeModeActive, setRouteModeActive] = useState(false);
  const choosingDestination = !leftCollapsed && !routeModeActive && !!selectedConsistId &&
    (shuntingTab === 'move' || shuntingTab === 'uncouple');
  const destination = useRef<{id:string; s?:number} | null>(null);
  destination.current = choosingDestination && (pickedTarget || targetEdgeId)
    ? {id:pickedTarget?.edgeId ?? targetEdgeId, s:pickedTarget?.s} : null;
  const [routeOriginSignalId, setRouteOriginSignalId] = useState<string | null>(null);
  const [followedConsistId, setFollowedConsistId] = useState<string | null>(null);
  const followedConsistIdRef = useRef<string | null>(null);
  followedConsistIdRef.current = followedConsistId;
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastSeqRef = useRef(1);
  const alertedDeadlockIdsRef = useRef<Set<string>>(new Set());
  const conflictHighlightRef = useRef<ConflictHighlight | null>(null);
  const [hoveredContractId, setHoveredContractId] = useState<string | null>(null);
  const hoveredContractIdRef = useRef<string | null>(null);
  const [focusedContractId, setFocusedContractId] = useState<string | null>(null);
  const focusedContractIdRef = useRef<string | null>(null);
  const [hoveredSignal, setHoveredSignal] = useState<{
    id: string;
    x: number;
    y: number;
    stageW: number;
    stageH: number;
  } | null>(null);

  const showToast = useCallback(
    (
      level: ToastMessage['level'],
      message: string,
      action?: { label: string; onAction: () => void }
    ) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      const next: ToastMessage = {
        id: toastSeqRef.current++,
        level,
        message,
        actionLabel: action?.label,
        onAction: action?.onAction,
      };
      setToast(next);
      toastTimerRef.current = window.setTimeout(() => {
        setToast((cur) => (cur?.id === next.id ? null : cur));
      }, 3600);
    },
    []
  );

  const forceUi = useCallback(() => setUiTick((t) => t + 1), []);

  const setHoverContract = useCallback((id: string | null) => {
    hoveredContractIdRef.current = id;
    setHoveredContractId(id);
  }, []);

  const setFocusContract = useCallback((id: string | null) => {
    focusedContractIdRef.current = id;
    setFocusedContractId(id);
  }, []);

  const setSel = useCallback((next: SelectionState) => {
    selectionRef.current = next;
    setSelection(next);
  }, []);

  const setSelConsist = useCallback((id: string | null) => {
    if (id !== selectedConsistIdRef.current) {
      setTargetEdgeId('');
      setPickedTarget(null);
      setPickMode({active:false});
    }
    selectedConsistIdRef.current = id;
    setSelectedConsistId(id);
  }, []);

  const persistNow = useCallback(() => {
    const current = stateRef.current;
    if (!current || requests.pending) return;
    void saveSession(current).catch((err) => setLoadError('自动存档失败 · ' + String(err)));
  }, [requests]);

  const startSession = useCallback((sim: SimState) => {
    const proving = sim.map.id === 'trackwork_proving_ground';
    if (proving || stateRef.current?.map.id === 'trackwork_proving_ground') {
      setLeftCollapsed(proving);
      setRightCollapsed(proving);
    }
    stateRef.current = sim;
    setShowLocoShop(false);
    kickOverlay.current = null;
    kickHover.current = null;
    conflictHighlightRef.current = null;
    hoverRef.current = { kind: null, id: null };
    followedConsistIdRef.current = null;
    setFollowedConsistId(null);
    setHoveredSignal(null);
    hoveredTrip.current = null;
    setTripId(null);
    setTab('trains');
    history.reset(sim);
    quickSaveRef.current = null;
    try {
      quickSaveRef.current = window.localStorage.getItem(quickSaveKey(sim.map.id));
    } catch (err) {
      addLog(sim, 'warn', `无法读取本地快存：${String(err)}`);
    }
  }, [history]);

  const changeSession = useCallback(async (id: string, load: () => Promise<SimState>) => {
    const ownsRequest = requests.begin();
    setPendingId(id);
    setLoadError(null);
    try {
      const sim = await load();
      if (!ownsRequest()) return;
      const previous = stateRef.current;
      if (previous && previous.map.id !== sim.map.id) {
        await saveSession(previous);
        if (!ownsRequest()) return;
      }
      // Publish the selection only after the slot and resume pointer commit.
      await saveSession(sim);
      if (!ownsRequest()) return;
      if (sim.map.id === YOKKAICHI_51) setHasLegacyYard(true);
      startSession(sim);
      const first = getPlayerShunters(sim)[0];
      setSelConsist(first?.id ?? null);
      setSel({ kind: 'consist', id: first?.id ?? null });
      setPickedTarget(null);
      setPickMode({ active: false });
      setTargetEdgeId('');
      setShuntingTab('couple');
      setRouteModeActive(false);
      routeOriginRef.current = null;
      setRouteOriginSignalId(null);
      setHoverContract(null);
      setFocusContract(null);
      rendererRef.current?.fitMap(sim);
      const scenario = sim.map.id === YOKKAICHI_44 ? trialCase : undefined;
      if (scenario === 'reverse') {
        // Include the platform and the approaching train to its east.
        rendererRef.current?.focusPoint({ x: -10, y: 1 }, 3.15);
      } else {
        const focus = scenario === 'manual' ? 'north' : scenario === 'blocked' ? 'outer' : 'main_yard';
        const yard = sim.map.cameraBookmarks?.find(b => b.id === focus);
        if (yard) rendererRef.current?.focusPoint(yard.center, yard.zoom);
      }
      forceUi();
    } catch (err) {
      if (ownsRequest()) setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      if (ownsRequest()) {
        requests.cancel();
        setPendingId(null);
      }
    }
  }, [requests, forceUi, setFocusContract, setHoverContract, setSel, setSelConsist, startSession]);

  const handleSwitchBuiltinMap = useCallback((id: string) => {
    if (stateRef.current?.map.id === id) {
      requests.cancel();
      setPendingId(null);
      return;
    }
    return changeSession(id, async () => {
      let raw = await readMapSlot(id);
      if (!raw && !signalTrialBuild && id === YOKKAICHI_51) {
        raw = window.localStorage.getItem(quickSaveKey(id));
        if (!raw) throw new Error('未找到四日市旧局，请从地图菜单打开 44 架新版');
      }
      if (!raw) return newBuiltinSession(id);
      const restored = await library.restore(raw, id);
      await updateSavedTrackRules(restored);
      return restored;
    });
  }, [requests, changeSession]);

  // Initialize Canvas renderer + restore last opened map slot
  useEffect(() => {
    if (!canvasRef.current) return;
    const canvas = canvasRef.current;
    const renderer = new YardRenderer(canvas);
    // React's passive wheel handler cannot suppress page scrolling.
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const factor = event.deltaY < 0 ? 1.14 : 1 / 1.14;
      renderer.zoomAt(event.clientX - rect.left, event.clientY - rect.top, factor);
    };
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    rendererRef.current = renderer;

    // Changing canvas.width/height erases its bitmap. Apply the resize just
    // before drawing, never between requestAnimationFrame and composition.
    const handleResize = () => { resizePending.current = true; };
    const sizeObserver = new ResizeObserver(handleResize);
    sizeObserver.observe(canvas);
    window.addEventListener('resize', handleResize);
    let mounted = true;
    if (!signalTrialBuild) {
      void readMapSlot(YOKKAICHI_51).then(raw => {
        if (mounted && (raw || window.localStorage.getItem(quickSaveKey(YOKKAICHI_51)))) {
          setHasLegacyYard(true);
        }
      }).catch(err => {
        if (mounted) setLoadError('无法检查四日市旧局：' + String(err));
      });
    }
    void loadLastMapIdFromIndexedDB(sessionDatabase).then((id) => {
      if (mounted) void handleSwitchBuiltinMap(id ?? (signalTrialBuild ? YOKKAICHI_44 : DEFAULT_MAP_ID));
    });

    return () => {
      mounted = false;
      requests.cancel();
      sizeObserver.disconnect();
      canvas.removeEventListener('wheel', handleWheel);
      window.removeEventListener('resize', handleResize);
      rendererRef.current = null;
    };
  }, [handleSwitchBuiltinMap, requests]);

  const restoreRuntimeSnap = useCallback(
    (source: 'quick' | 'rewind') => {
      const current = stateRef.current;
      if (!current) return;
      try {
        const json = quickSaveRef.current;
        if (source === 'quick' && !json) return;
        const restored = source === 'rewind'
          ? history.rewind(current)
          : restoreRuntimeSnapshot(json!, current.map);
        if (!restored) return;
        if (source === 'quick') history.reset(restored);
        stateRef.current = restored;
        setShowLocoShop(false);
        setLoadError(null);
        persistNow();
        const firstShunter = restored.consists.find(
          (c) =>
            !c.dispatched &&
            c.controlMode !== 'external_ai' &&
            c.vehicles.some((v) => v.isLocomotive)
        );
        setSelConsist(firstShunter?.id ?? null);
        setSel({ kind: 'consist', id: firstShunter?.id ?? null });
        setRouteModeActive(false);
        routeOriginRef.current = null;
        setRouteOriginSignalId(null);
        setPickedTarget(null);
        setPickMode({ active: false });
        setTargetEdgeId('');
        setShuntingTab('couple');
        setHoverContract(null);
        setFocusContract(null);
        const seconds = Math.round(current.simTimeSec - restored.simTimeSec);
        showToast('success', source === 'quick' ? 'F8 已恢复当前地图的快存。' : `已回退 ${seconds} 秒。`);
        forceUi();
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    },
    [forceUi, history, persistNow, showToast, setFocusContract, setHoverContract, setSel, setSelConsist]
  );

  const handleQuickSave = useCallback(() => {
    const state = stateRef.current;
    if (!state) return;
    const json = serializeRuntimeSnapshot(state);
    quickSaveRef.current = json;
    try {
      window.localStorage.setItem(quickSaveKey(state.map.id), json);
      showToast('success', 'F5 已写入内存和当前地图的本地快存。');
    } catch (err) {
      showToast('error', `F5 仅写入内存，本地快存失败：${String(err)}`);
    }
    forceUi();
  }, [forceUi, showToast]);

  const handleQuickLoad = useCallback(() => restoreRuntimeSnap('quick'), [restoreRuntimeSnap]);
  const handleRewind15s = useCallback(() => restoreRuntimeSnap('rewind'), [restoreRuntimeSnap]);

  const handleFocusConsist = useCallback(
    (consistId: string) => {
      const state = stateRef.current;
      const renderer = rendererRef.current;
      if (!state || !renderer) return;
      const target = state.consists.find((c) => c.id === consistId && !c.dispatched);
      if (!target) return;
      if (followedConsistIdRef.current && followedConsistIdRef.current !== target.id) {
        followedConsistIdRef.current = null;
        setFollowedConsistId(null);
      }
      const geos = computeAllGeometries(state);
      const poses = geos[target.id]?.vehiclePoses ?? [];
      const mid = poses[Math.floor(poses.length / 2)];
      if (mid) {
        const snap = renderer.getCameraSnapshot();
        renderer.focusPoint({ x: mid.x, y: mid.y }, Math.max(snap.zoom, 2.2));
        setSel({ kind: 'consist', id: target.id });
        forceUi();
      }
    },
    [forceUi, setSel]
  );

  // Global hotkeys: F9 (DevTools), F5 (quick save), F8 (quick load), 1-9 (player shunters)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (requests.pending) {
        if (e.key === 'F5' || e.key === 'F8') e.preventDefault();
        return;
      }
      if (e.key === 'F9') {
        e.preventDefault();
        setDevToolsOpen((v) => !v);
      } else if (e.key === 'F5') {
        e.preventDefault();
        handleQuickSave();
      } else if (e.key === 'F8') {
        e.preventDefault();
        handleQuickLoad();
      } else if (e.key === 'Escape') {
        if (showLocoShopRef.current) {
          setShowLocoShop(false);
          return;
        }
        if (showUpgradesRef.current) {
          setShowUpgrades(false);
          return;
        }
        setPickMode({active:false});
        setPickedTarget(null);
        setTargetEdgeId('');
        if (focusedContractIdRef.current !== null || hoveredContractIdRef.current !== null) {
          setFocusContract(null);
          setHoverContract(null);
        }
      } else if (
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        e.key >= '1' &&
        e.key <= '9' &&
        !showUpgradesRef.current &&
        !showLocoShopRef.current
      ) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName?.toUpperCase();
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target?.isContentEditable
        ) {
          return;
        }
        const state = stateRef.current;
        if (!state) return;
        const shunters = getPlayerShunters(state);
        const idx = Number(e.key) - 1;
        const picked = shunters[idx];
        if (!picked) return;
        e.preventDefault();
        if (selectedConsistIdRef.current === picked.id) {
          handleFocusConsist(picked.id);
        } else {
          setSelConsist(picked.id);
          setSel({ kind: 'consist', id: picked.id });
          setPickedTarget(null);
          forceUi();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    forceUi,
    handleFocusConsist,
    requests,
    handleQuickLoad,
    handleQuickSave,
    setFocusContract,
    setHoverContract,
    setSel,
    setSelConsist,
  ]);

  // Read panel geometry at the UI refresh rate, never in the animation loop.
  useEffect(() => { rendererRef.current?.updateMapOverlays(); });

  // Main animation, simulation & debounced IndexedDB autosave loop
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();
    let uiAccum = 0;
    let saveAccum = 0;
    let lastDrag = '';

    const frame = (ts: number) => {
      const dt = Math.min(0.08, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;
      if (requests.pending) {
        audio.silence();
        rafId = requestAnimationFrame(frame);
        return;
      }

      const state = stateRef.current;
      const renderer = rendererRef.current;
      if (state && renderer) {
        stepSimulation(state, dt);
        const geos = computeAllGeometries(state);

        // Smooth camera follow tracking (auto-releases if consist dispatches)
        const followId = followedConsistIdRef.current;
        if (followId) {
          const target = state.consists.find((c) => c.id === followId && !c.dispatched);
          if (target) {
            const poses = geos[target.id]?.vehiclePoses ?? [];
            const mid = poses[Math.floor(poses.length / 2)];
            if (mid) {
              renderer.followPointSmooth({ x: mid.x, y: mid.y }, 0.14);
            }
          } else {
            followedConsistIdRef.current = null;
            setFollowedConsistId(null);
          }
        }

        const activeContractId =
          hoveredContractIdRef.current ?? focusedContractIdRef.current;
        const contractFocus = activeContractId
          ? {
              contractId: activeContractId,
              locked:
                focusedContractIdRef.current !== null &&
                activeContractId === focusedContractIdRef.current,
            }
          : null;

        if (resizePending.current) {
          renderer.resize();
          resizePending.current = false;
        }
        renderer.render(
          state,
          selectionRef.current,
          hoverRef.current,
          selectedConsistIdRef.current,
          14,
          conflictHighlightRef.current,
          contractFocus,
          showBlockOverlayRef.current,
          signalRegionOverrideRef.current,
          hoveredTrip.current ?? deskTrip.current,
          kickOverlay.current,
          hoveredTrip.current ? undefined : deskBlocker.current,
          destination.current,
          geos
        );
        audio.update(state, geos, renderer.getCameraSnapshot(), ts);

        uiAccum += dt;
        if (uiAccum >= 0.14) {
          uiAccum = 0;
          const dragging = state.consists.find((c) => !c.derailed && !c.dispatched && c.dragWarning);
          const currentDrag = dragging ? dragging.id + dragging.dragWarning : '';
          if (dragging && currentDrag !== lastDrag) {
            const reason = dragging.dragWarning === 'chocks' ? '铁鞋未撤' : '列车管充风试风未完成';
            showToast('warn', dragging.name + ' · ' + reason + ' · 强拖擦伤轮对');
          }
          lastDrag = currentDrag;
          const activeDls = state.activeDeadlocks ?? [];
          const curIds = new Set(activeDls.map((d) => d.id));
          for (const prevId of [...alertedDeadlockIdsRef.current]) {
            if (!curIds.has(prevId)) alertedDeadlockIdsRef.current.delete(prevId);
          }
          for (const dl of activeDls) {
            if (!alertedDeadlockIdsRef.current.has(dl.id)) {
              alertedDeadlockIdsRef.current.add(dl.id);
              const firstCid = dl.consistIds[0];
              showToast(
                'warn',
                `⚠ 检测到 ${dl.consistIds.length} 车等待死锁环：${dl.summary}`,
                firstCid
                  ? {
                      label: '定位环锁',
                      onAction: () => handleFocusConsist(firstCid),
                    }
                  : undefined
              );
            }
          }
          forceUi();
        }

        saveAccum += dt;
        if (saveAccum >= 4.0) {
          saveAccum = 0;
          persistNow();
        }

        history.capture(state);
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [audio, forceUi, history, persistNow, requests]);

  // Canvas pointer interaction
  const kickPoint = (s: SimState, hit: ReturnType<YardRenderer['hitTest']>): KickPoint | null => {
    if (hit.kind === 'edge' && hit.id && hit.edgeS != null) return { edgeId: hit.id, s: Math.round(hit.edgeS * 10) / 10 };
    const c = hit.kind === 'consist' && s.consists.find((v) => v.id === hit.id);
    if (c && !isPowered(c)) return { edgeId: c.chain[0].edgeId, s: c.headS, targetId: c.id };
    return null;
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button === 1 || e.button === 2) {
      e.preventDefault();
      dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
      return;
    }

    if (e.button !== 0) return;
    const renderer = rendererRef.current;
    const state = stateRef.current;
    if (!renderer || !state || !canvasRef.current) return;

    const rect = canvasRef.current.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = renderer.hitTest(state, sx, sy, signalRegionOverrideRef.current);

    // Stage 2 one-click route mode: origin signal -> destination edge (or signal's edge)
    if (routeModeActive && state.interlockingMode === 'stage2_interlocking') {
      if (!routeOriginRef.current && hit.kind === 'signal' && hit.id) {
        const origin = state.map.signals.find(f => f.id === hit.id);
        if (state.map.id === YOKKAICHI_44 && origin && isAutomaticBlock(origin)) {
          showToast('warn', '自动闭塞信号不能作为手排始端，请选受控信号');
          return;
        }
        routeOriginRef.current = hit.id;
        setRouteOriginSignalId(hit.id);
        setSel({ kind: 'signal', id: hit.id });
        forceUi();
        return;
      }
      if (routeOriginRef.current) {
        let destEdgeId: string | null = null;
        if (hit.kind === 'edge' && hit.id) destEdgeId = hit.id;
        else if (hit.kind === 'signal' && hit.id) {
          destEdgeId = state.map.signals.find((s) => s.id === hit.id)?.edgeId ?? null;
        }
        if (destEdgeId) {
          const result = setInterlockedRoute(state, routeOriginRef.current, destEdgeId, (lvl, msg) =>
            addLog(state, lvl, msg)
          );
          if (!result.ok && state.map.id === YOKKAICHI_44) {
            showToast('warn', result.reason ?? '进路申请失败');
            forceUi();
            return;
          }
          routeOriginRef.current = null;
          setRouteOriginSignalId(null);
          setRouteModeActive(false);
          persistNow();
          forceUi();
          return;
        }
      }
    }

    // A label identifies a track, never a metre mark. Its anchor moves when
    // panning, so preserve automatic spotting unless the player picks the rail.
    if (choosingDestination && hit.kind === 'edge' && hit.id) {
      const edge = state.map.edges.find(e => e.id === hit.id);
      if (!edge) return;
      if (isPassengerPlatform(edge)) {
        showToast('warn', '客运站台不能作为调车目的地');
        return;
      }
      const precise = pickMode.active && !hit.label &&
        (pickMode.intent === 'move' || pickMode.intent === 'push_uncouple');
      if (!precise && !selectableDestination(state.map,edge)) {
        showToast('warn', '联络线请用“定点”选择轨面上的停车位置');
        return;
      }
      if (precise && hit.edgeS != null) {
        setPickedTarget({edgeId:edge.id,s:hit.edgeS});
        if (edge.trackType === 'lead' && getCompiledEdges(state.map)[edge.id].length < 25) {
          showToast('warn', '短渡线，请检查车列长度和停车位置');
        }
      } else {
        setPickedTarget(null);
      }
      setPickMode({active:false});
      setTargetEdgeId(selectableDestination(state.map,edge) ? edge.id : '');
      return;
    }

    // Handle active target picking mode
    if (pickMode.active) {
      const locoId = selectedConsistIdRef.current;
      if (pickMode.intent === 'kick') {
        const point = kickPoint(state, hit);
        if (point) {
          setPickedTarget(point);
          setPickMode({ active: false });
          kickHover.current = null;
        } else showToast('warn', '请选择编组股道或已停稳的车组');
        return;
      }
      if (pickMode.intent === 'couple' && hit.kind === 'consist' && hit.id && locoId && hit.id !== locoId) {
        const target = state.consists.find((c) => c.id === hit.id);
        const pref = pickMode.preferredEnd ?? 'auto';
        const endSuffix = pref === 'west' ? '（西端）' : pref === 'east' ? '（东端）' : '';
        enqueueTask(state, locoId, {
          type: 'couple',
          targetConsistId: hit.id,
          preferredEnd: pref,
          label: `连挂 ${target?.name ?? hit.id}${endSuffix}`,
        });
        setPickMode({ active: false });
        forceUi();
        return;
      }
      if (hit.kind) return;
    }

    // Only inspecting the map should change the desk tab. Locating a blocker
    // or selecting a shunter from the roster keeps the current ticket open.
    if (hit.id && hit.kind) setTab('device');
    if (hit.kind === 'facility' && hit.id) {
      const f = state.map.facilities?.find((item) => item.id === hit.id);
      if (f?.kind === 'derailer') commandToggleDerailer(state, hit.id);
      setSel({ kind: 'facility', id: hit.id });
      forceUi();
    } else if (hit.kind === 'switch' && hit.id) {
      commandThrowSwitch(state, hit.id);
      setSel({ kind: 'switch', id: hit.id });
      forceUi();
    } else if (hit.kind === 'signal' && hit.id) {
      commandToggleSignal(state, hit.id);
      setSel({ kind: 'signal', id: hit.id });
      forceUi();
    } else if (hit.kind === 'consist' && hit.id) {
      setSel({ kind: 'consist', id: hit.id });
      const clicked = state.consists.find((c) => c.id === hit.id);
      if (
        clicked &&
        clicked.controlMode !== 'external_ai' &&
        clicked.vehicles.some((v) => v.isLocomotive)
      ) {
        setSelConsist(clicked.id);
      }
      forceUi();
    } else if (hit.kind === 'edge' && hit.id) {
      setSel({ kind: 'edge', id: hit.id });
      forceUi();
    } else {
      dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const renderer = rendererRef.current;
    const state = stateRef.current;
    if (!renderer || !state || !canvasRef.current) return;

    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.lastX;
      const dy = e.clientY - dragRef.current.lastY;
      dragRef.current.lastX = e.clientX;
      dragRef.current.lastY = e.clientY;
      if (followedConsistIdRef.current && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
        followedConsistIdRef.current = null;
        setFollowedConsistId(null);
        addLog(state, 'info', '已手动拖动视野，自动解除镜头跟随。');
      }
      renderer.panBy(dx, dy);
      if (hoveredSignal) setHoveredSignal(null);
      return;
    }

    const rect = canvasRef.current.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = renderer.hitTest(state, sx, sy, signalRegionOverrideRef.current);
    kickHover.current = pickMode.active && pickMode.intent === 'kick' ? kickPoint(state, hit) : null;
    canvasRef.current.style.cursor = hit.label && !pickMode.active && !routeModeActive ? 'pointer' : '';
    hoverRef.current = { kind: hit.kind, id: hit.id, vehicleIndex: hit.vehicleIndex };
    if ((hit.kind === 'signal' || hit.kind === 'facility') && hit.id) {
      setHoveredSignal({
        id: hit.id,
        x: sx,
        y: sy,
        stageW: rect.width,
        stageH: rect.height,
      });
    } else if (hoveredSignal) {
      setHoveredSignal(null);
    }
  };

  const handleMouseLeaveCanvas = () => {
    dragRef.current.active = false;
    kickHover.current = null;
    if (canvasRef.current) canvasRef.current.style.cursor = '';
    hoverRef.current = { kind: null, id: null };
    setHoveredSignal(null);
  };

  const handleMouseUp = () => {
    dragRef.current.active = false;
  };

  const handleExportSave = () => {
    const state = stateRef.current;
    if (!state) return;
    const blob = new Blob([exportSaveJson(state)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yardmaster-save-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportMapFile = (file: File) => changeSession('import', async () =>
    createNewGame(parseMapJson(await file.text())));

  const handleImportSaveFile = (file: File) => changeSession('import', async () => {
    const sim = await library.restore(await file.text());
    await updateSavedTrackRules(sim);
    return sim;
  });

  const handleToggleFollowConsist = useCallback(
    (consistId: string) => {
      if (followedConsistIdRef.current === consistId) {
        followedConsistIdRef.current = null;
        setFollowedConsistId(null);
      } else {
        followedConsistIdRef.current = consistId;
        setFollowedConsistId(consistId);
        handleFocusConsist(consistId);
      }
      forceUi();
    },
    [forceUi, handleFocusConsist]
  );

  const handleFocusEdge = useCallback(
    (edgeId: string) => {
      const state = stateRef.current;
      const renderer = rendererRef.current;
      if (!state || !renderer) return;
      const comp = getCompiledEdges(state.map)[edgeId];
      if (!comp) return;
      followedConsistIdRef.current = null;
      setFollowedConsistId(null);
      const zone = getSpottingZones(state.map).get(edgeId);
      const mid = sampleEdge(comp, zone ? (zone.spotMinS + zone.spotMaxS) / 2 : comp.length * 0.5);
      const snap = renderer.getCameraSnapshot();
      renderer.focusPoint({ x: mid.x, y: mid.y }, zone ? 4.5 : Math.max(snap.zoom, 2.2));
      setSel({ kind: 'edge', id: edgeId });
      forceUi();
    },
    [forceUi, setSel]
  );

  const handleToggleFocusContract = useCallback(
    (contractId: string) => {
      const state = stateRef.current;
      const renderer = rendererRef.current;
      if (!state || !renderer) return;
      if (focusedContractIdRef.current === contractId) {
        setFocusContract(null);
        forceUi();
        return;
      }
      setFocusContract(contractId);
      followedConsistIdRef.current = null;
      setFollowedConsistId(null);

      const geos = computeAllGeometries(state);
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const c of state.consists) {
        if (c.dispatched) continue;
        const matched =
          c.externalMission?.contractId === contractId || c.externalMission?.pickupOrderIds?.includes(contractId) ||
          c.vehicles.some((v) => v.contractId === contractId);
        if (!matched) continue;
        const poses = geos[c.id]?.vehiclePoses ?? [];
        for (const p of poses) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
      }
      if (Number.isFinite(minX)) {
        const pad = 28;
        renderer.focusWorldBox(
          { minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad },
          110,
          3.8
        );
      } else {
        const contract = state.contracts.find((k) => k.id === contractId);
        if (contract?.targetPlatformEdgeId) {
          handleFocusEdge(contract.targetPlatformEdgeId);
        }
      }
      forceUi();
    },
    [forceUi, handleFocusEdge, setFocusContract]
  );

  const resolveConflictWorldPos = useCallback(
    (
      state: SimState,
      conflict: RouteConflictInfo,
      geos: ReturnType<typeof computeAllGeometries>
    ): Vec2 | null => {
      if (conflict.nodeId) {
        const node = state.map.nodes.find((n) => n.id === conflict.nodeId);
        if (node) return { x: node.pos.x, y: node.pos.y };
      }
      if (conflict.blockingConsistId) {
        const bGeo = geos[conflict.blockingConsistId];
        const mid = bGeo?.vehiclePoses[Math.floor((bGeo.vehiclePoses.length ?? 0) / 2)];
        if (mid) return { x: mid.x, y: mid.y };
      }
      if (conflict.edgeId) {
        const comp = getCompiledEdges(state.map)[conflict.edgeId];
        if (comp) {
          const p = sampleEdge(comp, comp.length * 0.5);
          return { x: p.x, y: p.y };
        }
      }
      return null;
    },
    []
  );

  const handleSetConsistRoute = useCallback(
    (consistId: string) => {
      const state = stateRef.current;
      if (!state) return;
      const geos = computeAllGeometries(state);
      const res = setInterlockedRouteForConsist(state, consistId, {
        geos,
        ensurePlanned: () => ensureConsistRoutePlanned(state, consistId),
        logFn: (lvl, msg) => addLog(state, lvl, msg),
      });

      let action: { label: string; onAction: () => void } | undefined;
      if (res.conflict && (res.conflict.nodeId || res.conflict.edgeId || res.conflict.blockingConsistId)) {
        const pos = resolveConflictWorldPos(state, res.conflict, geos);
        if (pos) {
          conflictHighlightRef.current = {
            edgeId: res.conflict.edgeId,
            nodeId: res.conflict.nodeId,
            blockingConsistId: res.conflict.blockingConsistId,
            worldPos: pos,
            expiresAtMs: performance.now() + 3200,
          };
          const snap = rendererRef.current?.getCameraSnapshot();
          const inView =
            snap &&
            pos.x >= snap.viewBounds.minX &&
            pos.x <= snap.viewBounds.maxX &&
            pos.y >= snap.viewBounds.minY &&
            pos.y <= snap.viewBounds.maxY;
          if (!inView || !res.ok || res.partial) {
            action = {
              label: '查看冲突点',
              onAction: () => {
                followedConsistIdRef.current = null;
                setFollowedConsistId(null);
                rendererRef.current?.focusPoint(pos, Math.max(snap?.zoom ?? 2.2, 2.2));
                forceUi();
              },
            };
          }
        }
      }

      const level: ToastMessage['level'] = !res.ok
        ? 'warn'
        : res.partial
          ? 'warn'
          : 'success';
      showToast(level, res.reason, action);
      forceUi();
    },
    [forceUi, resolveConflictWorldPos, showToast]
  );

  const handleReleaseIdleRoutes = useCallback(() => {
    const state = stateRef.current;
    if (!state) return;
    const geos = computeAllGeometries(state);
    const res = releaseIdleLockedRoutes(state, geos, (lvl, msg) => addLog(state, lvl, msg));
    showToast(res.releasedCount > 0 ? 'success' : 'warn', res.reason);
    forceUi();
  }, [forceUi, showToast]);

  const handleToggleHoldSignal = useCallback(
    (consistId: string) => {
      const state = stateRef.current;
      if (!state) return;
      commandToggleHoldSignal(state, consistId);
      forceUi();
    },
    [forceUi]
  );

  const handlePurchaseUpgrade = (id: UpgradeId) => {
    const state = stateRef.current;
    if (!state) return;
    const res = purchaseUpgrade(state, id, (lvl, msg) => addLog(state, lvl, msg));
    if (res.ok) {
      persistNow();
      forceUi();
    }
  };

  const handlePurchaseShunter = (params: PurchaseShunterParams) => {
    const state = stateRef.current;
    if (!state) return;
    const res = purchaseShunter(state, params);
    if (res.ok && res.consistId) {
      setShowLocoShop(false);
      setSelConsist(res.consistId);
      setSel({ kind: 'consist', id: res.consistId });
      setPickedTarget(null);
      handleFocusConsist(res.consistId);
      showToast('success', `新购 ${res.label} 已就位于 [${res.trackCode}] 股道`);
      persistNow();
      forceUi();
    } else {
      showToast('warn', res.reason ?? '采购调机失败');
      forceUi();
    }
  };

  const handleRetireShunter = (consistId: string) => {
    const state = stateRef.current;
    if (!state) return;
    const res = retireShunter(state, consistId);
    if (res.ok) {
      setShowLocoShop(false);
      if (followedConsistIdRef.current === consistId) {
        followedConsistIdRef.current = null;
        setFollowedConsistId(null);
      }
      const nextShunter = getPlayerShunters(state)[0] ?? null;
      if (selectedConsistIdRef.current === consistId) {
        setSelConsist(nextShunter?.id ?? null);
        setSel({ kind: 'consist', id: nextShunter?.id ?? null });
      }
      setPickedTarget(null);
      showToast(
        'success',
        `已出售 ${res.label}，到账 ¥${(res.refund ?? 0).toLocaleString()}`
      );
      persistNow();
      forceUi();
    } else {
      showToast('warn', res.reason ?? '无法出售该调机');
      forceUi();
    }
  };

  const handleSetZoneLabel = (consistId: string, zoneLabel: string) => {
    const state = stateRef.current;
    if (!state) return;
    if (setShunterZoneLabel(state, consistId, zoneLabel)) {
      persistNow();
      forceUi();
    }
  };

  const state = stateRef.current;
  const board = state && dispatchBoard(state, tripId);
  deskTrip.current = tab === 'trains' && !rightCollapsed ? board?.selected?.trip ?? null : null;
  deskBlocker.current = deskTrip.current ? board?.selected?.status?.block?.blockingConsistId : undefined;
  const activeIncidentCount = state
    ? state.incidents.filter((i) => !i.resolved).length
    : 0;

  return (
    <div className="ym-app" data-dock={layout} data-folded={rightCollapsed} aria-busy={!!pendingId}>
      {state && (
        <TopBar
          audio={audio}
          loading={!!pendingId}
          mapId={state.map.id}
          mapName={state.map.name}
          builtinMaps={hasLegacyYard ? BUILTIN_MAPS : NEW_MAPS}
          onSelectBuiltinMap={(id) => void handleSwitchBuiltinMap(id)}
          simTimeSec={state.simTimeSec}
          paused={state.paused}
          timeScale={state.timeScale}
          funds={state.funds}
          netIncome={state.economy?.netIncome ?? 0}
          onOpenLedger={() => { setRightCollapsed(false); setTab('ledger'); }}
          interlockingMode={state.interlockingMode}
          arsUnlocked={state.upgrades.arsAutoRouting}
          arsMainlineEnabled={state.arsMainlineEnabled}
          arsShuntingEnabled={state.arsShuntingEnabled}
          lockedRouteCount={state.lockedRoutes.length}
          routeModeActive={routeModeActive}
          signalSystem={signalRegionOverride ?? state.map.signalSystem ?? 'CN'}
          dispatchedCount={state.dispatchedCount}
          activeIncidentCount={activeIncidentCount}
          devToolsOpen={devToolsOpen}
          onToggleDevTools={() => setDevToolsOpen((v) => !v)}
          onTogglePause={() => {
            state.paused = !state.paused;
            // A page reload restores the autosave, independently of F5.
            if (state.paused) persistNow();
            forceUi();
          }}
          onSetTimeScale={(scale) => {
            state.timeScale = scale;
            forceUi();
          }}
          onToggleRouteMode={() => {
            setPickMode({active:false});
            routeOriginRef.current = null;
            setRouteOriginSignalId(null);
            setRouteModeActive((v) => !v);
          }}
          onReleaseIdleRoutes={handleReleaseIdleRoutes}
          onToggleArsMainline={() => {
            state.arsMainlineEnabled = !state.arsMainlineEnabled;
            addLog(
              state,
              'info',
              `CTC/ARS 正线自动放行已${state.arsMainlineEnabled ? '启用' : '暂停'}。`
            );
            forceUi();
          }}
          onToggleArsShunting={() => {
            state.arsShuntingEnabled = !state.arsShuntingEnabled;
            addLog(
              state,
              'info',
              `CTC/ARS 调车自动排路已${state.arsShuntingEnabled ? '启用' : '暂停'}。`
            );
            forceUi();
          }}
          onOpenUpgrades={() => setShowUpgrades(true)}
          onSetSignalSystem={(sys) => {
            const mapDefault = state.map.signalSystem ?? 'CN';
            setSignalRegionOverride(sys === mapDefault ? null : sys);
            forceUi();
          }}
          onFitView={() => rendererRef.current?.fitMap(state)}
          onAllSignalsRed={() => {
            commandResetAllSignalsRed(state);
            forceUi();
          }}
          resetLabel={!signalTrialBuild && state.map.id === YOKKAICHI_51 ? '打开 44 架新版' : '重置'}
          onResetYard={() => {
            if (!signalTrialBuild && state.map.id === YOKKAICHI_51) {
              void handleSwitchBuiltinMap(YOKKAICHI_44);
              return;
            }
            void changeSession(state.map.id, async () => {
              const builtin = BUILTIN_MAPS.some((m) => m.id === state.map.id);
              return builtin ? newBuiltinSession(state.map.id) : createNewGame(state.map);
            });
          }}
          onImportMapFile={handleImportMapFile}
          onExportSave={handleExportSave}
          onImportSaveFile={handleImportSaveFile}
        />
      )}

      {state && board && (state.map.trafficProfile?.clockface || state.externalTrains.length > 0) && (
        <TimetableHorizonStrip state={state} board={board}
          onHover={(trip) => { hoveredTrip.current = trip; }}
          onSelect={selectTrip} />
      )}
      <div className="ym-stage" inert={!!pendingId}>
        <div className="ym-map-view">
        {pendingId && <div className="ym-session-note">正在载入车站…</div>}
        <canvas
          ref={canvasRef}
          className={`ym-canvas ${pickMode.active || routeModeActive ? 'picking' : ''}`}
          onMouseDown={handleMouseDown}
          onDoubleClick={() => {
            if (!state || selection.kind !== 'consist' || (rendererRef.current?.camera.zoom ?? 0) < 2.5) return;
            const c = state.consists.find((item) => item.id === selection.id);
            if (c && !isPowered(c) && setSecurement(state, c, c.securementState === 'chocked' ? 'remove' : 'chock')) {
              showToast('success', c.securementState === 'chocked' ? '铁鞋已打好' : '铁鞋已撤 · 余风维持 35 秒');
              forceUi();
            }
          }}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseLeaveCanvas}
          onContextMenu={(e) => e.preventDefault()}
        />

        {state && <RollawayAlert state={state} focus={(id) => {
          setRightCollapsed(false);
          setTab('device');
          handleFocusConsist(id);
        }} />}
        {state && hoveredSignal && (() => {
          const facility = state.map.facilities?.find((f) => f.id === hoveredSignal.id);
          if (facility) {
            const device = state.derailers[facility.id];
            return (
              <div className="ym-signal-tooltip ym-facility-tooltip" role="status" style={{
                left: Math.max(8, Math.min(hoveredSignal.x + 15, hoveredSignal.stageW - 212)),
                top: Math.max(8, Math.min(hoveredSignal.y + 15, hoveredSignal.stageH - 110)),
              }}>
                {facility.kind === 'buffer_stop' ? (
                  <>
                    <strong>{facility.type === 'fixed' ? '固定式车挡' : '摩擦液压车挡'}</strong>
                    <span className="ym-num">止挡退距 {facility.setbackM} m</span>
                    <span className="ym-num">撞击容差 {facility.impactToleranceMps} m/s</span>
                  </>
                ) : (
                  <>
                    <strong>{facility.name ?? '脱轨器'}</strong>
                    <span className="ym-num">{facility.edgeId} · {facility.s.toFixed(2)} m {facility.direction === 1 ? '→' : '←'}</span>
                    {facility.kind === 'derailer' ? (
                      <span style={{ color: device.position === 'engaged' ? '#ffba79' : '#97d9b3' }}>
                        {device.position === 'engaged' ? '上轨防护' : '撤除放行'}
                        {device.lockedBy ? ' · 已锁闭' : state.interlockingMode === 'stage0_manual' ? ' · 左键切换' : ' · 联锁控制'}
                      </span>
                    ) : <span>{facility.inspection}</span>}
                  </>
                )}
              </div>
            );
          }
          const sigDef = state.map.signals.find((s) => s.id === hoveredSignal.id);
          const sigState = sigDef ? state.signals[sigDef.id] : null;
          if (!sigDef || !sigState) return null;
          const aspectInfo = getSignalAspect(state, sigDef.id);
          const effectiveRegion: SignalSystemId =
            signalRegionOverride ?? state.map.signalSystem ?? 'CN';
          const visual = resolveSignalVisual({
            region: effectiveRegion,
            role: resolveSignalRole(state.map, sigDef),
            aspect: aspectInfo.aspect,
            divergingSpeedKmh: aspectInfo.speedLimitKmh ?? undefined,
            interlockingStage: getInterlockingStageNumber(state.interlockingMode),
          });
          return (
            <SignalTooltip
              signalDef={sigDef}
              aspect={aspectInfo.aspect}
              visual={visual}
              aspectInfo={aspectInfo}
              systemId={effectiveRegion}
              cursorX={hoveredSignal.x}
              cursorY={hoveredSignal.y}
              stageWidth={hoveredSignal.stageW}
              stageHeight={hoveredSignal.stageH}
            />
          );
        })()}

        {loadError && (
          <div className="ym-error-toast">
            <strong>加载错误：</strong>
            <span>{loadError}</span>
            {state ? <button className="ym-btn ym-btn-xs" onClick={() => setLoadError(null)}>关闭</button>
              : <button className="ym-btn ym-btn-xs" onClick={() => void handleSwitchBuiltinMap(DEFAULT_MAP_ID)}>打开橡树岭</button>}
          </div>
        )}

        {routeModeActive && (
          <div className="ym-pick-banner">
            {routeOriginSignalId && state?.map.id === YOKKAICHI_44
              ? (state.map.signals.find(f => f.id === routeOriginSignalId)?.name ?? routeOriginSignalId) + ' → 请选择目标股道'
              : routeOriginSignalId
              ? '微机联锁：请点击目标股道（或终端信号机）以锁定进路…'
              : '微机联锁：请先点击始端信号机…'}
            <button
              className="ym-btn ym-btn-xs"
              onClick={() => {
                routeOriginRef.current = null;
                setRouteOriginSignalId(null);
                setRouteModeActive(false);
              }}
            >
              取消
            </button>
          </div>
        )}

        {pickMode.active && !routeModeActive && (
          <div className="ym-pick-banner">
            {pickMode.intent === 'couple'
              ? '请在画布上点击要连挂的目标车组…'
              : pickMode.intent === 'kick' ? '悬停查看预计轨迹，点击股道停点或静置车组'
              : '点轨面指定停点，点股道号恢复智能停靠'}
            <button
              className="ym-btn ym-btn-xs"
              onClick={() => setPickMode({ active: false })}
            >
              取消
            </button>
          </div>
        )}

        {followedConsistId && state && (
          <div className="ym-pick-banner ym-follow-banner">
            正在跟随：
            {state.consists.find((c) => c.id === followedConsistId)?.name ?? followedConsistId}
            <button
              className="ym-btn ym-btn-xs"
              onClick={() => {
                followedConsistIdRef.current = null;
                setFollowedConsistId(null);
              }}
            >
              解除跟随
            </button>
          </div>
        )}

        <ToastBanner toast={toast} onDismiss={() => setToast(null)} />

        {state && rendererRef.current && (
          <MinimapWidget
            key={state.map.id}
            state={state}
            viewBounds={rendererRef.current.getCameraSnapshot().viewBounds}
            conflictHighlight={conflictHighlightRef.current}
            onJumpToWorld={(pos) => {
              followedConsistIdRef.current = null;
              setFollowedConsistId(null);
              rendererRef.current?.focusPoint(pos);
              forceUi();
            }}
            onSelectBookmark={(bm) => {
              followedConsistIdRef.current = null;
              setFollowedConsistId(null);
                setHoveredSignal(null);
                hoverRef.current = { kind: null, id: null };
              rendererRef.current?.focusPoint(bm.center, bm.zoom);
              forceUi();
            }}
          />
        )}

        {state && (
            <ShunterPanel
              state={state}
              collapsed={leftCollapsed}
              onToggleCollapse={() => {
                setPickMode({active:false});
                setLeftCollapsed(v => !v);
              }}
              selectedConsistId={selectedConsistId}
              followedConsistId={followedConsistId}
              tab={shuntingTab}
              setTab={setShuntingTab}
              targetEdgeId={targetEdgeId}
              setTargetEdgeId={setTargetEdgeId}
              pickMode={pickMode}
              pickedTarget={pickedTarget}
              kickHover={kickHover.current}
              onForecast={onForecast}
              onSelectConsist={(id) => {
                setSelConsist(id);
                setSel({ kind: 'consist', id });
                setPickedTarget(null);
              }}
              onFocusConsist={handleFocusConsist}
              onToggleFollowConsist={handleToggleFollowConsist}
              onSetConsistRoute={handleSetConsistRoute}
              onToggleHoldSignal={handleToggleHoldSignal}
              onOpenShop={() => setShowLocoShop(true)}
              onRetireShunter={handleRetireShunter}
              onSetZoneLabel={handleSetZoneLabel}
              onClearPickedTarget={() => setPickedTarget(null)}
              onStartPick={(intent, preferredEnd) =>
                setPickMode({ active: true, intent, preferredEnd })
              }
              onCancelPick={() => setPickMode({ active: false })}
              onDispatchMove={(consistId, edgeId, s) => {
                const edge = state.map.edges.find((e) => e.id === edgeId);
                enqueueTask(state, consistId, {
                  type: 'move',
                  targetEdgeId: edgeId,
                  targetS: s,
                  label: s !== undefined
                    ? `移动至 [${edge?.code ?? edgeId}] ${s.toFixed(0)}m`
                    : `移动至 [${edge?.code ?? edgeId}]`,
                });
                setPickedTarget(null);
                setPickMode({active:false});
                forceUi();
              }}
              onDispatchCouple={(consistId, targetConsistId, preferredEnd) => {
                const target = state.consists.find((c) => c.id === targetConsistId);
                const pref = preferredEnd ?? 'auto';
                const endSuffix = pref === 'west' ? '（西端）' : pref === 'east' ? '（东端）' : '';
                enqueueTask(state, consistId, {
                  type: 'couple',
                  targetConsistId,
                  preferredEnd: pref,
                  label: `连挂 ${target?.name ?? targetConsistId}${endSuffix}`,
                });
                setPickedTarget(null);
                forceUi();
              }}
              onDispatchPushUncouple={(consistId, edgeId, s, count, splitAfterIndex) => {
                const edge = state.map.edges.find((e) => e.id === edgeId);
                enqueueTask(state, consistId, {
                  type: 'push_uncouple',
                  targetEdgeId: edgeId,
                  targetS: s,
                  uncoupleCount: count,
                  splitAfterIndex,
                  label: `推入 [${edge?.code ?? edgeId}] 解挂 ${count} 节`,
                });
                setPickedTarget(null);
                setPickMode({active:false});
                forceUi();
              }}
              onBrakeChange={forceUi}
              onUncoupleInPlace={(consistId, splitAfterIndex, airOnly) => {
                const res = requestUncouple(state, consistId, splitAfterIndex, airOnly);
                if (!res.ok && res.reason) {
                  addLog(state, 'warn', `原地解挂失败：${res.reason}`);
                }
                setPickedTarget(null);
                forceUi();
              }}
              onDispatchPortal={(consistId, portalNodeId) => {
                const p = state.map.nodes.find((n) => n.id === portalNodeId);
                enqueueTask(state, consistId, {
                  type: 'dispatch',
                  portalNodeId,
                  label: `发往 ${p?.portalConfig?.label ?? portalNodeId}`,
                });
                setPickedTarget(null);
                forceUi();
              }}
              onCancelTasks={(consistId) => {
                cancelTasks(state, consistId);
                setPickedTarget(null);
                forceUi();
              }}
              onEmergencyStop={(consistId) => {
                emergencyStopConsist(state, consistId);
                setPickedTarget(null);
                forceUi();
              }}
            />
        )}
        </div>

        {state && board && (
          <>
            <InspectorPanel
              board={board}
              tab={tab}
              onTab={setTab}
              onSelectTrip={selectTrip}
              layout={layout}
              onLayout={(next) => {
                setLayout(next);
                try {
                  localStorage.setItem(localKey(layoutKey), next);
                } catch (error) {
                  showToast('warn', '本次布局已切换，偏好保存失败 · ' + String(error));
                }
              }}
              onBrakeChange={forceUi}
              onAbandon={(id) => {
                if (!abandonContract(state, id)) showToast('warn', '车次正在执行，暂不能弃单');
                else {
                  if (focusedContractIdRef.current === id) setFocusContract(null);
                  addLog(state, 'warn', '已弃单，扣除违约金和信誉。场内车辆仍需调离。');
                  persistNow();
                }
                forceUi();
              }}
              state={state}
              collapsed={rightCollapsed}
              onToggleCollapse={() => setRightCollapsed((v) => !v)}
              selection={selection}
              followedConsistId={followedConsistId}
              hoveredContractId={hoveredContractId}
              focusedContractId={focusedContractId}
              signalRegionOverride={signalRegionOverride}
              onHoverContract={setHoverContract}
              onToggleFocusContract={handleToggleFocusContract}
              onFocusEdge={handleFocusEdge}
              onFocusConsist={handleFocusConsist}
              onToggleFollowConsist={handleToggleFollowConsist}
              onSetConsistRoute={handleSetConsistRoute}
              onToggleHoldSignal={handleToggleHoldSignal}
              onThrowSwitch={(nodeId) => {
                commandThrowSwitch(state, nodeId);
                forceUi();
              }}
              onToggleSignal={(sigId) => {
                commandToggleSignal(state, sigId);
                forceUi();
              }}
              onCallCrane={(incId) => {
                commandWreckCrane(state, incId);
                persistNow();
                forceUi();
              }}
              onAcceptContract={(contractId) => {
                const result = acceptContract(state, contractId, (lvl, msg) => addLog(state, lvl, msg));
                if (!result.ok) showToast('warn', result.reason ?? '接单失败');
                persistNow();
                forceUi();
              }}
              onCallPickup={(contractId) => {
                const result = callMainlinePickup(state, contractId, (lvl, msg) => addLog(state, lvl, msg));
                if (!result.ok) showToast('warn', result.reason ?? '提货失败');
                persistNow();
                forceUi();
              }}
              onCancelRoute={(routeId) => {
                cancelInterlockedRoute(state, routeId, (lvl, msg) => addLog(state, lvl, msg));
                forceUi();
              }}
              onReleaseIdleRoutes={handleReleaseIdleRoutes}
              onRecallBlockedLoco={(consistId) => {
                commandRecallBlockedExternalLoco(state, consistId);
                forceUi();
              }}
              onGrantClearance={(noticeId) => {
                const res = commandGrantExternalClearance(state, noticeId);
                showToast(
                  res.ok ? 'success' : 'warn',
                  res.ok ? '已同意闭塞，列车正在进入进站区间' : res.reason ?? '闭塞放行受阻'
                );
                persistNow();
                forceUi();
              }}
              onRerouteExternal={(noticeId, updates) => {
                const result = commandRerouteExternalTrain(state, noticeId, updates);
                if (!result.ok) showToast('warn', result.reason ?? '改道失败');
                persistNow();
                forceUi();
              }}
              onForceRerouteExternal={(consistId) => {
                const res = commandForceRerouteExternalTrain(state, consistId);
                showToast(res.ok ? 'success' : 'warn', res.reason);
                persistNow();
                forceUi();
              }}
            />

            <React.Suspense fallback={<div className="ym-session-note" role="status">正在载入面板…</div>}>
              {showUpgrades && (
                <UpgradeModal
                  state={state}
                  onClose={() => setShowUpgrades(false)}
                  onPurchase={handlePurchaseUpgrade}
                  onFocusEdge={(edgeId) => {
                    setShowUpgrades(false);
                    handleFocusEdge(edgeId);
                  }}
                />
              )}

              {showLocoShop && (
                <LocomotiveShopModal
                  state={state}
                  onClose={() => setShowLocoShop(false)}
                  onPurchase={handlePurchaseShunter}
                  onSell={handleRetireShunter}
                />
              )}

              {devToolsOpen && (
                <DevToolsDrawer
                  state={state}
                  onOpenProvingGround={() => {
                    setDevToolsOpen(false);
                    void handleSwitchBuiltinMap('trackwork_proving_ground');
                  }}
                  onBrakeChange={forceUi}
                  onRollawayTest={() => {
                    const blocked = Object.values(computeAllGeometries(state)).some((g) =>
                      g.occupiedEdgeSpans.some((p) => p.edgeId === 'TEST' && p.sMax > 80 && p.sMin < 175));
                    if (blocked || state.derailers.DR?.position !== 'engaged') {
                      showToast('warn', '请先清空 T18 西段并将脱轨器上轨。');
                      return;
                    }
                    const cut = devSpawnConsistOnEdge(state, 'TEST', 'boxcar', 1, 100);
                    if (!cut || !setSecurement(state, cut, 'remove')) return;
                    setDevToolsOpen(false);
                    setRightCollapsed(false);
                    setTab('device');
                    handleFocusConsist(cut.id);
                    rendererRef.current?.focusPoint({ x: 720, y: 640 }, 6);
                    state.paused = false;
                    addLog(state, 'warn', 'T18 防溜试验 · 35 秒余风后沿 5‰ 下坡滑向脱轨器');
                    forceUi();
                  }}
                  onRunDerailerTest={() => {
                    const train = state.consists.find((c) => c.id === 'T18');
                    if (!train || train.derailed || train.activeRoute || train.chain[0].edgeId !== 'TEST' ||
                        train.headS >= 170 || train.speed !== 0) {
                      addLog(state, 'warn', '请先重置靶场，或将 T18 停在脱轨器西侧。');
                      forceUi();
                      return;
                    }
                    setDevToolsOpen(false);
                    setSelConsist(train.id);
                    setSel({ kind: 'consist', id: train.id });
                    rendererRef.current?.focusPoint({ x: 710, y: 640 }, 4);
                    train.speed = 18;
                    state.paused = false;
                    addLog(state, 'warn', 'T18 冒进试验开始，初速度 64.8 km/h。');
                    forceUi();
                  }}
                  selectedConsistId={
                    selection.kind === 'consist' ? selection.id : selectedConsistId
                  }
                  rewindCount={history.count(state.simTimeSec)}
                  hasQuickSave={quickSaveRef.current !== null}
                  showBlockOverlay={showBlockOverlay}
                  signalRegionOverride={signalRegionOverride}
                  onSetSignalRegionOverride={setSignalRegionOverride}
                  onToggleBlockOverlay={() => setShowBlockOverlay((v) => !v)}
                  onClose={() => setDevToolsOpen(false)}
                  onAddFunds={(amount) => {
                    devAddFunds(state, amount);
                    forceUi();
                  }}
                  onUnlockAllTech={() => {
                    devUnlockAllTech(state);
                    persistNow();
                    forceUi();
                  }}
                  onSetStage={(mode) => {
                    devSetInterlockingStage(state, mode);
                    forceUi();
                  }}
                  onSetTimeScale={(scale) => {
                    state.timeScale = scale;
                    forceUi();
                  }}
                  onCompleteAllLoading={() => {
                    devCompleteAllLoading(state);
                    forceUi();
                  }}
                  onRefreshContracts={() => {
                    devRefreshContracts(state);
                    forceUi();
                  }}
                  onSpawnConsist={(edgeId, kind, count) => {
                    const spawned = devSpawnConsistOnEdge(state, edgeId, kind, count);
                    if (spawned) {
                      setSel({ kind: 'consist', id: spawned.id });
                    }
                    forceUi();
                  }}
                  onSpawnTestThrough={(isPax) => {
                    spawnTestThroughTrain(state, isPax, (lvl, msg) => addLog(state, lvl, msg));
                    forceUi();
                  }}
                  onDeleteSelectedConsist={() => {
                    const targetId =
                      selection.kind === 'consist' ? selection.id : selectedConsistId;
                    if (targetId && devDeleteConsist(state, targetId)) {
                      setSel({ kind: null, id: null });
                      forceUi();
                    }
                  }}
                  onRewind15s={handleRewind15s}
                  onQuickSave={handleQuickSave}
                  onQuickLoad={handleQuickLoad}
                />
              )}
            </React.Suspense>
          </>
        )}
      </div>
    </div>
  );
};
