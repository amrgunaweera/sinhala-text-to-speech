import React, { useState, useEffect } from 'react';
import {
  Key,
  ShieldCheck,
  ExternalLink,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  X,
  FileCode,
  Sparkles,
  Loader2,
  Plus,
  Trash2,
  RefreshCw,
} from 'lucide-react';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  apiKeys: string[];
  onSaveApiKeys: (keys: string[]) => void;
  hasEnvKey: boolean;
}

type KeyTestState = {
  status: 'idle' | 'testing' | 'success' | 'error';
  message: string;
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  apiKeys,
  onSaveApiKeys,
  hasEnvKey,
}) => {
  const [keys, setKeys] = useState<string[]>(apiKeys.length > 0 ? apiKeys : ['']);
  const [visibleIndices, setVisibleIndices] = useState<Record<number, boolean>>({});
  const [testStates, setTestStates] = useState<Record<number, KeyTestState>>({});
  const [envTestState, setEnvTestState] = useState<KeyTestState>({ status: 'idle', message: '' });
  const [isTestingAll, setIsTestingAll] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setKeys(apiKeys.length > 0 ? [...apiKeys] : ['']);
      setVisibleIndices({});
      setTestStates({});
      setEnvTestState({ status: 'idle', message: '' });
    }
  }, [apiKeys, isOpen]);

  if (!isOpen) return null;

  const nonEmptyKeys = keys.map((k) => k.trim()).filter(Boolean);

  const handleSave = () => {
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const k of keys) {
      const trimmed = k.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        cleaned.push(trimmed);
      }
    }
    onSaveApiKeys(cleaned);
    onClose();
  };

  const handleKeyChange = (index: number, value: string) => {
    setKeys((prev) => {
      const next = [...prev];
      next[index] = value;
      return next;
    });
    setTestStates((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
  };

  const handleAddKey = () => {
    setKeys((prev) => [...prev, '']);
  };

  const handleRemoveKey = (index: number) => {
    setKeys((prev) => {
      if (prev.length <= 1) return [''];
      return prev.filter((_, i) => i !== index);
    });
    setTestStates({});
    setVisibleIndices({});
  };

  const toggleVisibility = (index: number) => {
    setVisibleIndices((prev) => ({ ...prev, [index]: !prev[index] }));
  };

  const testSingleKey = async (index: number, rawKey: string) => {
    const trimmed = rawKey.trim();
    if (!trimmed) {
      setTestStates((prev) => ({
        ...prev,
        [index]: { status: 'error', message: 'Please enter an API key to test.' },
      }));
      return;
    }

    setTestStates((prev) => ({
      ...prev,
      [index]: { status: 'testing', message: 'Verifying key...' },
    }));

    try {
      const res = await fetch('/api/settings/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-gemini-api-key': trimmed,
        },
        body: JSON.stringify({ apiKey: trimmed }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setTestStates((prev) => ({
          ...prev,
          [index]: { status: 'success', message: 'Valid and working!' },
        }));
      } else {
        setTestStates((prev) => ({
          ...prev,
          [index]: {
            status: 'error',
            message: data.error || 'Failed to authenticate with Gemini API.',
          },
        }));
      }
    } catch (e: any) {
      setTestStates((prev) => ({
        ...prev,
        [index]: { status: 'error', message: e?.message || 'Could not reach server endpoint.' },
      }));
    }
  };

  const handleTestAllOrEnv = async () => {
    if (nonEmptyKeys.length === 0 && hasEnvKey) {
      setEnvTestState({ status: 'testing', message: 'Verifying .env API key...' });
      try {
        const res = await fetch('/api/settings/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const data = await res.json();
        if (res.ok && data.success) {
          setEnvTestState({ status: 'success', message: 'Environment API key is valid and working!' });
        } else {
          setEnvTestState({
            status: 'error',
            message: data.error || 'Failed to authenticate with Gemini API.',
          });
        }
      } catch (e: any) {
        setEnvTestState({
          status: 'error',
          message: e?.message || 'Could not reach server endpoint.',
        });
      }
      return;
    }

    setIsTestingAll(true);
    try {
      await Promise.all(
        keys.map((k, idx) => (k.trim() ? testSingleKey(idx, k) : Promise.resolve()))
      );
    } finally {
      setIsTestingAll(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-900/60 shrink-0">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
              <Key className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-semibold text-slate-100 text-sm sm:text-base">Gemini API Settings</h2>
              <p className="text-xs text-slate-400">
                Add one or more API keys for automatic failover when a key hits its limit
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 space-y-5 text-sm overflow-y-auto">
          {/* Status Banner */}
          {hasEnvKey && nonEmptyKeys.length === 0 && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-xs flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Active from Environment / .env</p>
                <p className="text-emerald-400/80 text-[11px] mt-0.5">
                  A Gemini API key was detected in your system environment or local{' '}
                  <code className="bg-emerald-950/50 px-1 py-0.5 rounded">.env</code> file. You can leave this blank to use it, or add custom keys below (the .env key remains as a fallback).
                </p>
              </div>
            </div>
          )}

          {/* Auto-Failover Info */}
          <div className="p-3 rounded-xl bg-amber-500/5 border border-amber-500/20 text-xs text-slate-300 flex items-start gap-2.5">
            <RefreshCw className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <p className="text-[11px] leading-relaxed text-slate-300/90">
              <strong className="text-amber-300">Automatic Key Failover:</strong> Keys are used in order. If a key is invalid or runs out of usage quota, the next working key is automatically selected to complete your task.
            </p>
          </div>

          {/* API Keys List */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                <span>Gemini API Keys</span>
                {nonEmptyKeys.length > 0 && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 font-normal">
                    {nonEmptyKeys.length} {nonEmptyKeys.length === 1 ? 'key' : 'keys'} configured
                  </span>
                )}
              </label>
              <a
                href="https://aistudio.google.com/app/apikey"
                target="_blank"
                rel="noreferrer"
                className="text-xs text-amber-400 hover:text-amber-300 flex items-center gap-1 hover:underline"
              >
                Get API Key <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            <div className="space-y-2.5">
              {keys.map((keyValue, index) => {
                const isVisible = !!visibleIndices[index];
                const state = testStates[index];

                return (
                  <div key={index} className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono text-slate-500 w-6 text-right shrink-0">
                        #{index + 1}
                      </span>

                      <div className="relative flex-1">
                        <input
                          type={isVisible ? 'text' : 'password'}
                          value={keyValue}
                          onChange={(e) => handleKeyChange(index, e.target.value)}
                          placeholder={
                            index === 0 && hasEnvKey
                              ? 'Using .env key (enter key to add custom)'
                              : 'AIzaSy...'
                          }
                          className="w-full bg-slate-950 border border-slate-800 focus:border-amber-500/60 focus:ring-1 focus:ring-amber-500/40 rounded-xl px-3.5 py-2 text-xs sm:text-sm text-slate-100 placeholder:text-slate-600 outline-none pr-10 font-mono transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => toggleVisibility(index)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 transition-colors"
                          title={isVisible ? 'Hide key' : 'Show key'}
                        >
                          {isVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => testSingleKey(index, keyValue)}
                        disabled={!keyValue.trim() || state?.status === 'testing'}
                        className="px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-300 hover:text-white transition-colors shrink-0 flex items-center gap-1 text-xs"
                        title="Test this API key"
                      >
                        {state?.status === 'testing' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                        ) : state?.status === 'success' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        ) : state?.status === 'error' ? (
                          <AlertCircle className="w-3.5 h-3.5 text-rose-400" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                        )}
                        <span className="hidden sm:inline">Test</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleRemoveKey(index)}
                        disabled={keys.length === 1 && !keyValue}
                        className="p-2 rounded-xl bg-slate-800/70 hover:bg-rose-500/20 disabled:opacity-30 text-slate-400 hover:text-rose-300 transition-colors shrink-0"
                        title="Remove key"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {state && state.status !== 'idle' && (
                      <div
                        className={`ml-8 px-3 py-1.5 rounded-lg border text-[11px] flex items-center gap-1.5 ${
                          state.status === 'testing'
                            ? 'bg-slate-800/60 border-slate-700 text-slate-300'
                            : state.status === 'success'
                            ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
                            : 'bg-rose-500/10 border-rose-500/20 text-rose-300'
                        }`}
                      >
                        {state.status === 'testing' && (
                          <Loader2 className="w-3 h-3 animate-spin shrink-0 text-amber-400" />
                        )}
                        {state.status === 'success' && (
                          <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                        )}
                        {state.status === 'error' && (
                          <AlertCircle className="w-3 h-3 text-rose-400 shrink-0" />
                        )}
                        <span className="truncate">{state.message}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleAddKey}
              className="w-full py-2 px-3 rounded-xl border border-dashed border-slate-700 hover:border-amber-500/50 bg-slate-950/40 hover:bg-slate-900 text-slate-300 hover:text-amber-300 text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Another API Key</span>
            </button>
          </div>

          {/* Env key test feedback */}
          {envTestState.status !== 'idle' && (
            <div
              className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                envTestState.status === 'testing'
                  ? 'bg-slate-800/60 border-slate-700 text-slate-300'
                  : envTestState.status === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
                  : 'bg-rose-500/10 border-rose-500/20 text-rose-300'
              }`}
            >
              {envTestState.status === 'testing' && (
                <Loader2 className="w-4 h-4 animate-spin shrink-0 text-amber-400" />
              )}
              {envTestState.status === 'success' && (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              )}
              {envTestState.status === 'error' && (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              )}
              <span className="truncate">{envTestState.message}</span>
            </div>
          )}

          {/* Secondary fallback notice */}
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 text-xs text-slate-400 space-y-1.5">
            <div className="flex items-center gap-1.5 text-slate-300 font-medium">
              <FileCode className="w-3.5 h-3.5 text-amber-400" />
              <span>Desktop .env Fallback</span>
            </div>
            <p className="text-[11px] leading-relaxed text-slate-400">
              You can also place a file named <code className="text-amber-300 font-mono">.env</code> in the same folder as the <code className="text-amber-300 font-mono">SinhalaVoice Studio.exe</code> file containing:
            </p>
            <pre className="p-2 bg-slate-900 rounded-lg text-[11px] font-mono text-slate-300 border border-slate-800 select-all overflow-x-auto">
              GEMINI_API_KEY="AIzaSyYourGeminiApiKeyHere"
            </pre>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 bg-slate-900/80 border-t border-slate-800 flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={handleTestAllOrEnv}
            disabled={
              isTestingAll ||
              envTestState.status === 'testing' ||
              (nonEmptyKeys.length === 0 && !hasEnvKey)
            }
            className="px-3 py-1.5 rounded-xl text-xs font-medium text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-700 transition-colors flex items-center gap-1.5 disabled:opacity-50"
          >
            {isTestingAll || envTestState.status === 'testing' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            )}
            <span>{nonEmptyKeys.length > 1 ? 'Test All Keys' : 'Test Key'}</span>
          </button>

          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-xl text-xs font-medium text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="px-4 py-1.5 rounded-xl text-xs font-medium bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold transition-colors shadow-sm shadow-amber-500/20"
            >
              Save & Apply
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
