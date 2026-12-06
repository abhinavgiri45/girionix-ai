/**
 * GIRIONIX AI — SAFE INTERNAL DIAGNOSTICS STORE
 *
 * Tracks non-sensitive OpenRouter connection & streaming telemetry:
 * - connectionStatus, selectedModel, activeKeySlot (1-5), fallbackAttempts,
 *   httpStatus, errorCategory, latencyMs, streamingStatus.
 *
 * NEVER stores or exposes any API keys or credentials.
 */

const initialSnapshot = {
  provider: 'openrouter',
  connectionStatus: 'idle',
  selectedModel: '',
  activeKeySlot: null,
  fallbackAttempts: 0,
  totalAttempts: 0,
  httpStatus: null,
  errorCategory: 'none',
  latencyMs: null,
  streamingStatus: 'idle',
  configuredSlots: [],
  lastUpdated: null,
  message: ''
};

let currentSnapshot = { ...initialSnapshot };
let recentHistory = [];

function notifyListeners() {
  if (typeof window === 'undefined') return;
  try {
    window.__GIRIONIX_DIAGNOSTICS__ = {
      current: { ...currentSnapshot },
      history: [...recentHistory]
    };
    window.dispatchEvent(new CustomEvent('girionix:diagnostics-updated', {
      detail: { current: { ...currentSnapshot }, history: [...recentHistory] }
    }));
  } catch (_) {}
}

export const diagnostics = {
  getSnapshot() {
    return {
      current: { ...currentSnapshot },
      history: [...recentHistory]
    };
  },

  update(patch = {}, recordHistory = false) {
    currentSnapshot = {
      ...currentSnapshot,
      ...patch,
      lastUpdated: new Date().toISOString()
    };

    if (recordHistory) {
      recentHistory = [
        { ...currentSnapshot },
        ...recentHistory
      ].slice(0, 20);
    }

    notifyListeners();
    return { ...currentSnapshot };
  },

  reset() {
    currentSnapshot = { ...initialSnapshot };
    recentHistory = [];
    notifyListeners();
  },

  async fetchServerPoolStatus(verify = false) {
    const query = verify ? '?verify=true' : '';
    const response = await fetch(`/api/openrouter/status${query}`, {
      method: 'GET',
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      this.update({
        configuredSlots: Array.isArray(data.configuredSlots) ? data.configuredSlots : [],
        connectionStatus: data.configured ? (currentSnapshot.connectionStatus === 'idle' ? 'ready' : currentSnapshot.connectionStatus) : 'error'
      });
    }
    return { ok: response.ok, status: response.status, data };
  }
};
