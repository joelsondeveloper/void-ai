import { calibrationKey, parseCalibration, storeCalibration, type CalibrationRecord } from "../../src/web/voice-calibration.ts";
import { parseVoiceFlags, storeVoiceFlags, voiceFlagsKey, type VoiceFlags } from "../../src/web/voice-flags.ts";
import { emptyMetrics, foldMetric, parseMetrics, type VoiceMetrics } from "../../src/web/voice-metrics.ts";
import { voiceTrace } from "./voice-recorder.ts";

/**
 * The voice plan's flags and listening totals on this device (Phase 1). The totals are only numbers (counts and
 * milliseconds), kept in localStorage when the flag "metricas" is on; this page's totals live in memory either way
 * while the trace is on. Nothing is sent.
 */
const metricsKey = "void:voz-metricas";

function read(key: string) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null) {
  try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* Private mode. */ }
}

export const loadVoiceFlags = (): VoiceFlags => parseVoiceFlags(read(voiceFlagsKey));
export function saveVoiceFlags(flags: VoiceFlags) { write(voiceFlagsKey, storeVoiceFlags(flags)); }
/** The last passive calibration on this device: numbers only (voice-calibration.ts). */
export const loadCalibration = () => parseCalibration(read(calibrationKey));
export function saveCalibration(record: CalibrationRecord) { write(calibrationKey, storeCalibration(record)); }

class Telemetry {
  /** This page since it opened. */
  page: VoiceMetrics = emptyMetrics();
  /** This device since the totals were last cleared (only with the flag on). */
  device: VoiceMetrics = emptyMetrics();
  private persist = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private untap: (() => void) | undefined;
  private readonly listeners = new Set<() => void>();
  private snapshot = { page: this.page, device: this.device };

  /** Starts folding trace events. `persist`: also keep the device totals (flag "metricas"). */
  start(persist: boolean) {
    this.persist = persist;
    if (persist) this.device = parseMetrics(read(metricsKey));
    this.untap ??= voiceTrace.tap((type, data) => {
      const page = foldMetric(this.page, type, data);
      const device = this.persist ? foldMetric(this.device, type, data) : this.device;
      if (page === this.page && device === this.device) return;
      this.page = page;
      this.device = device;
      this.changed();
      if (this.persist && !this.saveTimer) this.saveTimer = setTimeout(() => this.save(), 2_000);
    });
    this.changed();
  }

  private save() {
    this.saveTimer = undefined;
    if (this.persist) write(metricsKey, JSON.stringify(this.device));
  }

  clear() {
    this.page = emptyMetrics();
    this.device = emptyMetrics();
    write(metricsKey, null);
    this.changed();
  }

  private changed() {
    this.snapshot = { page: this.page, device: this.device };
    for (const listener of this.listeners) listener();
  }

  read = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
}

export const voiceTelemetry = new Telemetry();
