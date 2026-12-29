import { describe, expect, it } from 'vitest';
import yokkaichiData from '../public/maps/yokkaichi_jr_yard.json';
import oakridgeData from '../public/maps/industrial_branch_yard.json';
import {
  acceptContract,
  commandGrantExternalClearance,
  createSimulationState,
  parseMapJson,
  spawnTestThroughTrain,
  stepSimulation,
} from '../src/core';
import { Camera } from '../src/renderer/camera';

describe('regional rolling stock catalog (CN / JP / US / EU)', () => {
  it('spawns authentic JP locomotives, KIHA75 coaches, and Japanese freight cars on Yokkaichi map', () => {
    const map = parseMapJson(JSON.stringify(yokkaichiData));
    const state = createSimulationState(map);

    // 1. Through passenger train -> authentic 4-car JRC_KIHA75 self-propelled DMU (120 km/h)
    const paxNotice = spawnTestThroughTrain(state, true);
    paxNotice.spawnAtSec = state.simTimeSec;
    stepSimulation(state, 0.2);
    const paxConsist = state.consists.find((c) => c.id === paxNotice.consistId);
    expect(paxConsist).toBeDefined();
    expect(paxConsist!.vehicles.length).toBe(4);
    expect(paxConsist!.vehicles[0].modelId).toBe('JRC_KIHA75');
    expect(paxConsist!.vehicles[0].code.startsWith('キハ75-')).toBe(true);
    expect(paxConsist!.vehicles[0].isLocomotive).toBe(true);
    expect(paxConsist!.vehicles[1].modelId).toBe('JRC_KIHA75');
    expect(paxConsist!.vehicles[1].code.startsWith('キハ75-')).toBe(true);

    // 2. Accept an available inbound contract -> readable destinationHint & JP freight prefix
    const avail = state.contracts.find((c) => c.status === 'available' && c.kind === 'inbound');
    if (avail) {
      expect(acceptContract(state, avail.id).ok).toBe(true);
      const notice = state.externalTrains.find((t) => t.contractId === avail.id)!;
      const grant = commandGrantExternalClearance(state, notice.id);
      expect(grant.ok).toBe(true);
      const ext = state.consists.find((c) => c.id === notice.consistId);
      expect(ext).toBeDefined();
      expect(ext!.vehicles[0].code.startsWith('DF200-')).toBe(true);
      const car = ext!.vehicles[1];
      expect(/^\d+$/.test(car.destinationHint ?? '')).toBe(false);
    }
  });

  it('preserves authentic CN DF4D and YZ25G rolling stock on Oakridge CN map', () => {
    const map = parseMapJson(JSON.stringify(oakridgeData));
    const state = createSimulationState(map);

    const paxNotice = spawnTestThroughTrain(state, true);
    paxNotice.spawnAtSec = state.simTimeSec;
    stepSimulation(state, 0.2);
    const paxConsist = state.consists.find((c) => c.id === paxNotice.consistId);
    expect(paxConsist).toBeDefined();
    expect(paxConsist!.vehicles[0].modelId).toBe('DF4D-MAIN');
    expect(paxConsist!.vehicles[1].modelId).toBe('YZ25G');
  });
});

describe('Camera adaptive pan & zoom clamping', () => {
  it('clamps extreme pan offsets and over-zoom-out strictly inside safe world bounds', () => {
    const cam = new Camera();
    const bounds = { minX: -500, maxX: 500, minY: -300, maxY: 300 };
    cam.fitBounds(bounds, 1280, 720, 48);

    const bw = bounds.maxX - bounds.minX;
    const bh = bounds.maxY - bounds.minY;
    const padX = Math.max(120, bw * 0.18);
    const padY = Math.max(120, bh * 0.18);

    // Extreme pan +100000 px right & down
    cam.panByScreenDelta(-100000, -100000);
    expect(cam.cx).toBeLessThanOrEqual(bounds.maxX + padX);
    expect(cam.cy).toBeLessThanOrEqual(bounds.maxY + padY);

    // Extreme pan -100000 px left & up
    cam.panByScreenDelta(200000, 200000);
    expect(cam.cx).toBeGreaterThanOrEqual(bounds.minX - padX);
    expect(cam.cy).toBeGreaterThanOrEqual(bounds.minY - padY);

    // Extreme zoom out
    cam.zoomAt(640, 360, 0.001, 1280, 720);
    expect(cam.zoom).toBeGreaterThanOrEqual(cam.minZoom);
    // Entire map still fills at least ~55% of viewport along the constraining axis
    const renderedW = bw * cam.zoom;
    const renderedH = bh * cam.zoom;
    expect(renderedW >= 1280 * 0.55 || renderedH >= 720 * 0.55).toBe(true);
  });
});
