import type { EscortRing, MissionNotice, RegionTimerBar, ReserveMarker } from '../core/simulation';

/** Optional simulation reads used by the public field overlay. */
export interface MissionFeedbackSource {
  getEscortRings?(): readonly EscortRing[];
  getNotices?(): readonly MissionNotice[];
  getRegionTimerBars?(): readonly RegionTimerBar[];
  getReserveMarkers?(): readonly ReserveMarker[];
}

export function missionFeedback(source: MissionFeedbackSource): {
  escorts: readonly EscortRing[];
  notices: readonly MissionNotice[];
  bars: (RegionTimerBar & { fraction: number; text: string })[];
  markers: readonly ReserveMarker[];
} {
  return {
    escorts: source.getEscortRings?.() ?? [],
    notices: source.getNotices?.() ?? [],
    bars: (source.getRegionTimerBars?.() ?? []).map(bar => ({
      ...bar,
      fraction: bar.totalSeconds > 0 ? Math.max(0, Math.min(1, bar.elapsedSeconds / bar.totalSeconds)) : 0,
      text: bar.elapsedSeconds >= bar.totalSeconds ? `${bar.label} · burned` : `${bar.label} · fire ${Math.floor(bar.elapsedSeconds)}/${bar.totalSeconds}s`,
    })),
    markers: source.getReserveMarkers?.() ?? [],
  };
}
