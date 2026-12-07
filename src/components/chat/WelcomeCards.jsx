import React from 'react';
import { Code2, Sigma, Layers, Clapperboard, Sparkles, ArrowUpRight, ShieldCheck } from 'lucide-react';

const STARTER_PROMPTS = [
  {
    id: 'code',
    icon: Code2,
    accent: 'text-cyan-400 bg-cyan-500/10 border-cyan-500/20 group-hover:border-cyan-400/50',
    title: 'Fullstack Code & Debug',
    subtitle: 'Build components, APIs, and clean refactors',
    prompt: 'Build a clean, accessible React + Tailwind analytics summary card component with responsive layout and clear state handling.'
  },
  {
    id: 'math',
    icon: Sigma,
    accent: 'text-purple-400 bg-purple-500/10 border-purple-500/20 group-hover:border-purple-400/50',
    title: 'Math & Step-by-Step Proofs',
    subtitle: 'LaTeX derivations and analytical intuition',
    prompt: "Derive Euler's identity e^(i*pi) + 1 = 0 step by step using Taylor series, formatted with clear LaTeX equations."
  },
  {
    id: 'architecture',
    icon: Layers,
    accent: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20 group-hover:border-emerald-400/50',
    title: 'System & API Architecture',
    subtitle: 'High-reliability design & cloud tradeoffs',
    prompt: 'Compare sequential 5-key API failover vs round-robin routing for streaming LLM gateways, including SSE failure recovery.'
  },
  {
    id: 'creative',
    icon: Clapperboard,
    accent: 'text-amber-400 bg-amber-500/10 border-amber-500/20 group-hover:border-amber-400/50',
    title: 'Screenplay & Creative Direction',
    subtitle: 'Narrative scenes, scripts & ideation',
    prompt: 'Write an evocative opening scene in Fountain screenplay format set inside a sunlit orbital research observatory.'
  }
];

export default function WelcomeCards({ userName, onOpenAbout, onSelectPrompt, onPrefillPrompt }) {
  return (
    <div className="flex flex-col items-center justify-center text-center px-4 sm:px-6 py-6 sm:py-10 max-w-3xl mx-auto w-full animate-fadeIn select-none">
      {/* Live Cloud Architecture Badge */}
      <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.09] text-[11px] font-mono text-gray-300 mb-5 shadow-sm">
        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
        <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
        <span>Direct OpenRouter Cloud • 5-Key Resilient Streaming</span>
      </div>

      {/* Greeting Hero */}
      <h1 className="text-3xl sm:text-5xl md:text-6xl font-extrabold tracking-tight mb-2.5 leading-tight">
        <span className="bg-gradient-to-r from-[#4d82f3] via-[#7b61ff] to-[#38bdf8] bg-clip-text text-transparent">
          Hello, {userName || 'Explorer'}
        </span>
      </h1>

      <h2 className="text-base sm:text-xl md:text-2xl font-medium text-gray-400 tracking-tight mb-7">
        What would you like to build or explore today?
      </h2>

      {/* Starter Action Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full text-left mb-6">
        {STARTER_PROMPTS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectPrompt && onSelectPrompt(item.prompt)}
              className="group relative p-4 rounded-2xl bg-[#0e1018]/90 hover:bg-[#141724] border border-white/[0.08] hover:border-cyan-500/35 transition-all duration-200 cursor-pointer shadow-sm hover:shadow-glow-cyan/10 flex items-start gap-3.5"
            >
              <div className={`p-2.5 rounded-xl border transition-colors shrink-0 ${item.accent}`}>
                <Icon className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-white group-hover:text-cyan-200 transition-colors">
                    {item.title}
                  </span>
                  <ArrowUpRight className="w-3.5 h-3.5 text-gray-500 group-hover:text-cyan-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all shrink-0" />
                </div>
                <p className="text-xs text-gray-400 leading-snug line-clamp-2">
                  {item.subtitle}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {/* Quick Utility Action Row */}
      <div className="flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={() => (onPrefillPrompt ? onPrefillPrompt('/') : onSelectPrompt && onSelectPrompt('/'))}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#131418] hover:bg-[#1a1b22] border border-white/[0.08] hover:border-cyan-500/30 text-xs text-gray-400 hover:text-gray-200 transition-all cursor-pointer shadow-sm group"
        >
          <span className="px-1.5 py-0.5 rounded bg-white/[0.08] text-cyan-400 font-mono font-bold text-xs border border-white/10 group-hover:border-cyan-500/40">/</span>
          <span>
            Type <strong className="text-gray-200 font-mono">/</strong> for <strong className="text-cyan-300 font-semibold">Girionix tools</strong>
          </span>
        </button>

        {onOpenAbout && (
          <a
            href="/intro"
            onClick={(e) => {
              e.preventDefault();
              onOpenAbout();
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/25 text-xs text-cyan-300 hover:text-white font-medium transition-all cursor-pointer shadow-sm"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Explore Girionix /intro</span>
            <ArrowUpRight className="w-3.5 h-3.5 opacity-80" />
          </a>
        )}
      </div>
    </div>
  );
}
