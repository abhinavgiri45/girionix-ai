import React, { useState, useEffect } from 'react';
import { 
  X, 
  Key, 
  ShieldCheck, 
  Sliders, 
  Cpu, 
  Check, 
  Lock,
  RefreshCw,
  Zap,
  Volume2,
  Sparkles,
  Globe,
  User,
  Heart,
  Calendar,
  Eye,
  EyeOff,
  Activity,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { storage } from '../../services/storage';
import { openrouter } from '../../services/openrouter';
import { universalApiEngine } from '../../services/universalApiEngine';
import { geminiStudioEngine } from '../../services/geminiStudioEngine';
import { giriOrbitBridge } from '../../services/giriOrbitBridge';
import { diagnostics } from '../../services/diagnostics';

export default function SettingsModal({ isOpen, onClose, onApiKeyUpdated }) {
  const isNormalUser = !giriOrbitBridge.isOrbitMode();
  const [providerConfig, setProviderConfig] = useState(universalApiEngine.getProviderConfig());
  const [customBaseUrl, setCustomBaseUrl] = useState(providerConfig.baseUrl);
  const [apiKeyInput, setApiKeyInput] = useState(providerConfig.apiKey);
  const [customModelId, setCustomModelId] = useState(() => storage.getCustomModelId());
  const [customModelName, setCustomModelName] = useState(() => storage.getCustomModelName());
  const [showApiKey, setShowApiKey] = useState(false);

  const [userProfile, setUserProfile] = useState(() => storage.getUserProfile());
  const [settings, setSettings] = useState(storage.getSettings());
  const [verificationStatus, setVerificationStatus] = useState(null);
  const [alwaysDirectChat, setAlwaysDirectChat] = useState(() => {
    try { return localStorage.getItem('girionix_always_direct_chat') === 'true'; } catch (_) { return false; }
  });
  const [showToolsInHeader, setShowToolsInHeader] = useState(() => {
    try {
      const s = storage.getSettings();
      return s.showToolsInHeader !== false;
    } catch (_) { return true; }
  });
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [diagSnapshot, setDiagSnapshot] = useState(() => diagnostics.getSnapshot().current);
  const [poolLoading, setPoolLoading] = useState(false);

  useEffect(() => {
    const onDiag = (e) => {
      if (e.detail?.current) setDiagSnapshot(e.detail.current);
    };
    window.addEventListener('girionix:diagnostics-updated', onDiag);
    return () => window.removeEventListener('girionix:diagnostics-updated', onDiag);
  }, []);

  useEffect(() => {
    if (isOpen) {
      setShowToolsInHeader(storage.getSettings().showToolsInHeader !== false);
      const cfg = universalApiEngine.getProviderConfig();
      setProviderConfig(cfg);
      setCustomBaseUrl(cfg.baseUrl || 'https://openrouter.ai/api/v1');
      setApiKeyInput(cfg.apiKey);
      setCustomModelId(storage.getCustomModelId());
      setCustomModelName(storage.getCustomModelName());
      setSettings(storage.getSettings());
      setUserProfile(storage.getUserProfile());
      setVerificationStatus(null);
      setAlwaysDirectChat(localStorage.getItem('girionix_always_direct_chat') === 'true');
      setSavedSuccess(false);
      setShowApiKey(false);
      setDiagSnapshot(diagnostics.getSnapshot().current);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleApiKeyChange = (val) => {
    setApiKeyInput(val);
    const trimmed = (val || '').trim();
    if (trimmed.startsWith('sk-or-') && (!customBaseUrl || !customBaseUrl.includes('openrouter.ai'))) {
      setCustomBaseUrl('https://openrouter.ai/api/v1');
    }
  };

  const handleVerify = async () => {
    setVerificationStatus({ loading: true });
    const baseUrl = (customBaseUrl || 'https://openrouter.ai/api/v1').trim();
    const isCustomEndpoint = Boolean(baseUrl && !baseUrl.includes('openrouter.ai'));
    const result = await openrouter.verifyKey(apiKeyInput, {
      providerId: isCustomEndpoint ? 'custom' : 'openrouter',
      baseUrl
    });
    setVerificationStatus({ loading: false, ...result });
  };

  const handleSave = () => {
    if (isNormalUser) {
      const trimmedKey = (apiKeyInput || '').trim();
      const trimmedModelId = (customModelId || '').trim();
      const trimmedModelName = (customModelName || '').trim();
      const trimmedBaseUrl = (customBaseUrl || '').trim();

      storage.setCustomModelId(trimmedModelId);
      storage.setCustomModelName(trimmedModelName);
      storage.setApiKey(trimmedKey);

      const isCustomEndpoint = Boolean(trimmedBaseUrl && !trimmedBaseUrl.includes('openrouter.ai'));
      const detected = universalApiEngine.detectProviderFromKey(trimmedKey);
      const providerId = detected?.providerId || (isCustomEndpoint ? 'custom' : 'openrouter');

      universalApiEngine.saveProviderConfig({
        providerId,
        baseUrl: trimmedBaseUrl || 'https://openrouter.ai/api/v1',
        apiKey: trimmedKey,
        autoUpgradeEnabled: false
      });

      if (trimmedKey.startsWith('AIzaSy')) {
        geminiStudioEngine.setApiKey(trimmedKey);
        try {
          localStorage.setItem('girionix_gemini_api_key', trimmedKey);
        } catch (_) {}
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('girionix:key-updated'));
        window.dispatchEvent(new Event('storage'));
        window.dispatchEvent(new CustomEvent('girionix:custom-model-updated', {
          detail: { customModelId: trimmedModelId, customModelName: trimmedModelName }
        }));
      }

      if (onApiKeyUpdated) onApiKeyUpdated(trimmedKey);
    }

    try {
      localStorage.setItem('girionix_always_direct_chat', alwaysDirectChat ? 'true' : 'false');
    } catch (_) {}

    if (userProfile && userProfile.name && userProfile.name.trim()) {
      storage.setUserProfile({
        name: userProfile.name.trim(),
        gender: userProfile.gender || 'prefer_not_to_say',
        age: userProfile.age || ''
      });
    }

    storage.saveSettings(settings);
    setSavedSuccess(true);
    setTimeout(() => {
      setSavedSuccess(false);
      onClose();
    }, 600);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-2xl animate-fadeIn">
      <div className="w-full max-w-2xl rounded-3xl bg-[#080B14] border border-cyan-500/30 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        
        {/* Header */}
        <div className="p-5 border-b border-white/10 flex items-center justify-between bg-white/[0.02]">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-2xl bg-gradient-to-br from-cyan-500/20 to-purple-500/20 border border-cyan-500/40 text-cyan-300">
              <Sliders className="w-5 h-5 animate-pulse" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white tracking-tight flex items-center gap-2">
                <span>Settings</span>
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-300 text-[10px] font-mono border border-cyan-500/30">
                  {isNormalUser ? 'Custom Model' : 'Workspace'}
                </span>
              </h2>
              <p className="text-xs text-gray-400">
                {isNormalUser 
                  ? 'Configure your custom model endpoint, user profile, and speech settings.'
                  : 'Configure user profile and speech preferences for your workspace.'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl text-gray-400 hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">

          {/* 0. USER IDENTITY & PERSONALIZATION */}
          <div className="p-5 rounded-2xl bg-gradient-to-b from-[#111425] to-black/60 border border-purple-500/30 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                <User className="w-4 h-4 text-purple-400" />
                <span className="text-sm font-bold text-white">User Identity & Personalization</span>
              </div>
              <span className="text-[10px] font-mono text-cyan-300 bg-cyan-500/10 px-2 py-0.5 rounded-full border border-cyan-500/20">
                Custom Tailored
              </span>
            </div>

            <p className="text-xs text-gray-300 font-sans leading-relaxed">
              Personalize how Girionix AI addresses you. Optional gender and age help customize explanations, tone, analogies, and coding style to your exact experience level.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Name */}
              <div className="space-y-1">
                <label className="text-[11px] font-mono text-gray-300 flex items-center gap-1 font-bold">
                  <User className="w-3 h-3 text-cyan-400" />
                  <span>Name</span>
                </label>
                <input
                  type="text"
                  value={userProfile.name || ''}
                  onChange={(e) => setUserProfile(prev => ({ ...prev, name: e.target.value }))}
                  placeholder="Your Name"
                  className="w-full px-3 py-2 rounded-xl bg-[#090B14] border border-white/15 focus:border-cyan-400 text-white placeholder-gray-500 text-xs focus:outline-none"
                />
              </div>

              {/* Gender */}
              <div className="space-y-1">
                <label className="text-[11px] font-mono text-gray-300 flex items-center gap-1 font-bold">
                  <Heart className="w-3 h-3 text-purple-400" />
                  <span>Gender</span>
                </label>
                <select
                  value={userProfile.gender || 'prefer_not_to_say'}
                  onChange={(e) => setUserProfile(prev => ({ ...prev, gender: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl bg-[#090B14] border border-white/15 focus:border-purple-400 text-white text-xs focus:outline-none cursor-pointer"
                >
                  <option value="prefer_not_to_say" className="bg-[#0b0d19] text-gray-300">Prefer not to say</option>
                  <option value="male" className="bg-[#0b0d19] text-gray-300">Male</option>
                  <option value="female" className="bg-[#0b0d19] text-gray-300">Female</option>
                  <option value="non_binary" className="bg-[#0b0d19] text-gray-300">Non-binary</option>
                  <option value="other" className="bg-[#0b0d19] text-gray-300">Other</option>
                </select>
              </div>

              {/* Age */}
              <div className="space-y-1">
                <label className="text-[11px] font-mono text-gray-300 flex items-center gap-1 font-bold">
                  <Calendar className="w-3 h-3 text-cyan-400" />
                  <span>Age Range</span>
                </label>
                <select
                  value={userProfile.age || ''}
                  onChange={(e) => setUserProfile(prev => ({ ...prev, age: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl bg-[#090B14] border border-white/15 focus:border-cyan-400 text-white text-xs focus:outline-none cursor-pointer"
                >
                  <option value="" className="bg-[#0b0d19] text-gray-300">Select (Optional)</option>
                  <option value="under_18" className="bg-[#0b0d19] text-gray-300">Under 18</option>
                  <option value="18-24" className="bg-[#0b0d19] text-gray-300">18 - 24</option>
                  <option value="25-34" className="bg-[#0b0d19] text-gray-300">25 - 34</option>
                  <option value="35-49" className="bg-[#0b0d19] text-gray-300">35 - 49</option>
                  <option value="50+" className="bg-[#0b0d19] text-gray-300">50+</option>
                </select>
              </div>
            </div>
          </div>

          {/* 1. CUSTOM MODEL (NORMAL USERS ONLY) */}
          {isNormalUser ? (
            <div className="p-5 rounded-2xl bg-gradient-to-b from-purple-950/20 to-black/60 border border-purple-500/30 space-y-4 shadow-xl">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-purple-400" />
                  <span className="text-sm font-bold text-white">Custom Model</span>
                </div>
                <span className="text-[10px] font-mono text-purple-300 bg-purple-500/10 px-2.5 py-0.5 rounded-full border border-purple-500/30 flex items-center gap-1 font-semibold">
                  <Sparkles className="w-2.5 h-2.5" />
                  Normal User Feature
                </span>
              </div>

              <p className="text-xs text-gray-300 font-sans leading-relaxed">
                Connect your own custom AI model directly into Girionix AI. Configure your model ID, API key, and optional OpenAI-compatible endpoint. Once saved, activate it via <strong>⚙️ Custom Model</strong> in the model menu.
              </p>

              {/* Provider Quick Presets */}
              <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-white/[0.03] border border-white/10">
                <span className="text-[10px] font-mono text-gray-400 font-bold">1-Click Presets:</span>
                <button
                  type="button"
                  onClick={() => {
                    setCustomModelName('OpenRouter Free Auto');
                    setCustomModelId('openrouter/free');
                    setCustomBaseUrl('https://openrouter.ai/api/v1');
                    setApiKeyInput('');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-[11px] font-mono flex items-center gap-1 cursor-pointer transition-all"
                >
                  <Globe className="w-3 h-3 text-cyan-400" />
                  <span>OpenRouter (Server Pool)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCustomModelName('Local Ollama');
                    setCustomModelId('llama3');
                    setCustomBaseUrl('http://localhost:11434/v1');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-gray-300 border border-white/10 text-[11px] font-mono flex items-center gap-1 cursor-pointer transition-all"
                >
                  <Cpu className="w-3 h-3 text-purple-400" />
                  <span>Local Ollama</span>
                </button>
              </div>

              {/* Model Friendly Name */}
              <div className="space-y-1.5 font-mono text-xs">
                <label className="text-gray-300 font-bold flex items-center gap-1.5">
                  <span>Custom Model Friendly Name:</span>
                </label>
                <input
                  type="text"
                  value={customModelName}
                  onChange={(e) => setCustomModelName(e.target.value)}
                  placeholder="e.g. My Claude 3.5 Sonnet, Local Llama 70B, Custom DeepSeek"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/80 border border-white/15 text-white text-xs font-mono focus:border-purple-400 focus:outline-none transition-colors"
                />
              </div>

              {/* Model ID */}
              <div className="space-y-1.5 font-mono text-xs">
                <label className="text-gray-300 font-bold flex items-center gap-1.5">
                  <span>Custom Model ID / Identifier:</span>
                </label>
                <input
                  type="text"
                  value={customModelId}
                  onChange={(e) => setCustomModelId(e.target.value)}
                  placeholder="e.g. nvidia/nemotron-3-ultra-550b-a55b:free, openrouter/free, anthropic/claude-3.5-sonnet"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/80 border border-white/15 text-cyan-300 text-xs font-mono focus:border-cyan-400 focus:outline-none transition-colors"
                />
                <p className="text-[10px] text-gray-500 font-sans">
                  The exact model identifier required by OpenRouter or your custom OpenAI-compatible endpoint.
                </p>
              </div>

              {/* API Key */}
              <div className="space-y-1.5 font-mono text-xs">
                <div className="flex justify-between items-center">
                  <label className="text-gray-300 font-bold flex items-center gap-1.5">
                    <Key className="w-3.5 h-3.5 text-cyan-400" />
                    <span>API Key / Bearer Token (Optional Override):</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowApiKey(!showApiKey)}
                    className="text-[11px] text-cyan-400 hover:text-cyan-300 font-sans cursor-pointer flex items-center gap-1 transition-colors"
                  >
                    {showApiKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{showApiKey ? 'Hide Key' : 'Show Key'}</span>
                  </button>
                </div>
                <input
                  type={showApiKey ? 'text' : 'password'}
                  value={apiKeyInput}
                  onChange={(e) => handleApiKeyChange(e.target.value)}
                  placeholder="Optional override key (leave blank for built-in OpenRouter pool)"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-black/80 border border-white/15 text-white text-xs font-mono focus:border-cyan-400 focus:outline-none transition-colors"
                />
              </div>

              {/* Custom Base URL Endpoint */}
              <div className="space-y-1.5 font-mono text-xs">
                <label className="text-gray-300 font-bold flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-purple-400" />
                  <span>Custom Base Endpoint URL (Optional):</span>
                </label>
                <input
                  type="text"
                  value={customBaseUrl}
                  onChange={(e) => setCustomBaseUrl(e.target.value)}
                  placeholder="https://openrouter.ai/api/v1 (or custom API URL)"
                  className="w-full px-3.5 py-2 rounded-xl bg-black/80 border border-white/15 text-purple-300 text-xs font-mono focus:border-purple-400 focus:outline-none transition-colors"
                />
                <p className="text-[10px] text-gray-500 font-sans">
                  Defaults to OpenRouter (<code className="text-gray-400">https://openrouter.ai/api/v1</code>) using server-side 5-key fallback. Leave API key blank for built-in OpenRouter.
                </p>
              </div>

              {/* Test Connection Button */}
              <div className="pt-2 border-t border-white/10 flex items-center justify-between">
                <button
                  type="button"
                  onClick={handleVerify}
                  disabled={verificationStatus?.loading}
                  className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-40 text-cyan-400 hover:text-cyan-300 border border-white/10 flex items-center gap-1.5 cursor-pointer text-xs font-mono transition-all"
                >
                  {verificationStatus?.loading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                  <span>Test Connection</span>
                </button>
              </div>

              {/* Verification Result Feedback */}
              {verificationStatus && (
                <div className={`p-3.5 rounded-xl text-xs font-mono space-y-1.5 ${
                  verificationStatus.valid 
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30' 
                    : 'bg-rose-500/10 text-rose-400 border border-rose-500/30'
                }`}>
                  <div className="flex items-center gap-2 font-bold">
                    {verificationStatus.valid ? <Check className="w-4 h-4 text-emerald-400" /> : <X className="w-4 h-4 text-rose-400" />}
                    <span>{verificationStatus.valid ? `✅ ${verificationStatus.label || 'Connection Valid'} — Ready for inference` : `⚠️ ${verificationStatus.message}`}</span>
                  </div>
                  {verificationStatus.valid && (verificationStatus.usage !== undefined || verificationStatus.limit !== undefined) && (
                    <div className="text-[11px] text-gray-300 font-sans pl-6 space-y-0.5 pt-1 border-t border-emerald-500/20">
                      {verificationStatus.usage !== undefined && (
                        <div>Usage on key: <span className="font-mono text-emerald-300 font-bold">${typeof verificationStatus.usage === 'number' ? verificationStatus.usage.toFixed(4) : verificationStatus.usage}</span></div>
                      )}
                      {verificationStatus.limit && (
                        <div>Credit limit: <span className="font-mono text-cyan-300 font-bold">${verificationStatus.limit}</span></div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : null}

          {/* 3. STARTUP & WORKSPACE ROUTING PREFERENCE */}
          <div className="p-5 rounded-2xl bg-white/[0.02] border border-white/5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono uppercase text-gray-400 tracking-wider flex items-center gap-1.5 font-bold">
                <Globe className="w-4 h-4 text-cyan-400" />
                <span>Startup Landing Page & Routing</span>
              </span>
              <span className="text-[10px] font-mono text-cyan-400">Direct Workspace</span>
            </div>

            <div className="p-3.5 rounded-xl bg-black/40 border border-white/5 flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-bold text-white flex items-center gap-2">
                  <span>Start directly in Chat Workspace (/chat)</span>
                  {alwaysDirectChat && (
                    <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-300 text-[9px] font-mono border border-cyan-500/30">
                      Active
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-gray-400 font-sans">
                  When enabled, visiting <code className="text-cyan-300">https://girionix-ai.pages.dev</code> bypasses the announcement page and opens Chat immediately.
                </div>
              </div>

              <button
                type="button"
                onClick={() => setAlwaysDirectChat(!alwaysDirectChat)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  alwaysDirectChat ? 'bg-cyan-500 shadow-glow-cyan' : 'bg-white/10'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                    alwaysDirectChat ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* Show Tools Pill Button Toggle */}
            <div className="p-3.5 rounded-xl bg-black/40 border border-white/5 flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-bold text-white flex items-center gap-2">
                  <span>Show "Tools" button in header</span>
                  {showToolsInHeader && (
                    <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-300 text-[9px] font-mono border border-cyan-500/30">
                      Enabled
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-gray-400 font-sans">
                  Show or hide the quick Tools pill button in the top navigation bar. (You can still open tools anytime via <code className="text-cyan-300">/tools</code>).
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  const updated = !showToolsInHeader;
                  setShowToolsInHeader(updated);
                  storage.saveSettings({ ...storage.getSettings(), showToolsInHeader: updated });
                }}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                  showToolsInHeader ? 'bg-cyan-500 shadow-glow-cyan' : 'bg-white/10'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                    showToolsInHeader ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>

          {/* 4. VOICE ACOUSTICS & HYPERPARAMETERS */}
          <div className="p-5 rounded-2xl bg-white/[0.02] border border-white/5 space-y-4">
            <h3 className="text-xs font-mono uppercase text-gray-400 tracking-wider flex items-center gap-2 font-bold">
              <Volume2 className="w-4 h-4 text-cyan-400" />
              Voice Acoustics & Speech Speed
            </h3>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono">
                <span className="text-gray-300">Speech Rate</span>
                <span className="text-cyan-400 font-bold">{settings.voiceSpeed || 1.05}x</span>
              </div>
              <input
                type="range"
                min="0.75"
                max="1.5"
                step="0.05"
                value={settings.voiceSpeed || 1.05}
                onChange={(e) => setSettings({ ...settings, voiceSpeed: parseFloat(e.target.value) })}
                className="w-full accent-cyan-400 cursor-pointer"
              />
            </div>
          </div>

          {/* 4. REASONING TEMPERATURE */}
          <div className="p-5 rounded-2xl bg-white/[0.02] border border-white/5 space-y-3">
            <div className="flex justify-between text-xs font-mono">
              <span className="text-gray-300 flex items-center gap-1.5 font-bold">
                <Cpu className="w-3.5 h-3.5 text-purple-400" />
                <span>Creativity & Reasoning Temperature</span>
              </span>
              <span className="text-cyan-400 font-bold">{settings.temperature}</span>
            </div>
            <input
              type="range"
              min="0.0"
              max="1.0"
              step="0.05"
              value={settings.temperature}
              onChange={(e) => setSettings({ ...settings, temperature: parseFloat(e.target.value) })}
              className="w-full accent-cyan-400 cursor-pointer"
            />
          </div>

          {/* 5. COLLAPSIBLE INTERNAL DIAGNOSTICS (OPERATOR ONLY) */}
          <div className="rounded-2xl bg-white/[0.015] border border-white/5 overflow-hidden">
            <button
              type="button"
              onClick={async () => {
                const next = !showDiagnostics;
                setShowDiagnostics(next);
                if (next && (!diagSnapshot.configuredSlots || diagSnapshot.configuredSlots.length === 0)) {
                  setPoolLoading(true);
                  try { await diagnostics.fetchServerPoolStatus(false); } catch (_) {}
                  setPoolLoading(false);
                }
              }}
              className="w-full px-5 py-3 flex items-center justify-between text-xs font-mono text-gray-400 hover:text-gray-200 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Activity className="w-3.5 h-3.5 text-cyan-400" />
                <span>System Diagnostics (Internal)</span>
              </span>
              {showDiagnostics ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            {showDiagnostics && (
              <div className="px-5 pb-4 pt-2 border-t border-white/5 space-y-3 text-[11px] font-mono">
                <div className="grid grid-cols-2 gap-2">
                  <div className="p-2 rounded-lg bg-black/50 border border-white/5">
                    <div className="text-gray-500">Connection Status</div>
                    <div className="text-cyan-300 font-bold">{diagSnapshot.connectionStatus || 'idle'}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-black/50 border border-white/5">
                    <div className="text-gray-500">Streaming Status</div>
                    <div className="text-emerald-300 font-bold">{diagSnapshot.streamingStatus || 'idle'}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-black/50 border border-white/5 col-span-2">
                    <div className="text-gray-500">Selected Model</div>
                    <div className="text-white truncate">{diagSnapshot.selectedModel || 'none'}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-black/50 border border-white/5">
                    <div className="text-gray-500">Active Key Slot</div>
                    <div className="text-purple-300 font-bold">
                      {diagSnapshot.activeKeySlot ? `Slot ${diagSnapshot.activeKeySlot} / 5` : '—'}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-black/50 border border-white/5">
                    <div className="text-gray-500">Fallback Attempts</div>
                    <div className="text-amber-300 font-bold">{diagSnapshot.fallbackAttempts ?? 0}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-black/50 border border-white/5">
                    <div className="text-gray-500">HTTP Status</div>
                    <div className="text-gray-200">{diagSnapshot.httpStatus ?? '—'}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-black/50 border border-white/5">
                    <div className="text-gray-500">Error Category</div>
                    <div className="text-rose-300">{diagSnapshot.errorCategory || 'none'}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-black/50 border border-white/5">
                    <div className="text-gray-500">Response Latency</div>
                    <div className="text-gray-200">{diagSnapshot.latencyMs !== null ? `${diagSnapshot.latencyMs} ms` : '—'}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-black/50 border border-white/5">
                    <div className="text-gray-500">Configured Slots</div>
                    <div className="text-cyan-200">
                      {diagSnapshot.configuredSlots?.length ? diagSnapshot.configuredSlots.join(', ') : '—'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={poolLoading}
                  onClick={async () => {
                    setPoolLoading(true);
                    try { await diagnostics.fetchServerPoolStatus(true); } catch (_) {}
                    setPoolLoading(false);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-cyan-300 flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${poolLoading ? 'animate-spin' : ''}`} />
                  <span>{poolLoading ? 'Checking Pool...' : 'Verify Server Key Pool'}</span>
                </button>
              </div>
            )}
          </div>

        </div>

        {/* Footer */}
        <div className="p-4 border-t border-white/10 bg-white/[0.02] flex items-center justify-between">
          <button
            onClick={() => setSettings(storage.getSettings())}
            className="px-4 py-2 rounded-xl text-xs text-gray-400 hover:text-white transition-colors cursor-pointer"
          >
            Reset Defaults
          </button>

          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs text-gray-300 hover:text-white bg-white/5 hover:bg-white/10 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              className="px-5 py-2 rounded-xl text-xs font-extrabold text-black bg-gradient-to-r from-cyan-400 to-purple-400 hover:opacity-90 shadow-glow-cyan transition-all flex items-center gap-1.5 cursor-pointer"
            >
              {savedSuccess ? <Check className="w-3.5 h-3.5" /> : <Zap className="w-3.5 h-3.5" />}
              <span>{savedSuccess ? 'Saved' : 'Save & Apply'}</span>
            </button>
          </div>
        </div>

      </div>
    </div>
  );
}
