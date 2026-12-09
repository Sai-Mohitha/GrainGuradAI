import { useEffect, useRef, useState, type FormEvent } from 'react';
import { BookOpen, Send } from 'lucide-react';
import type { AssistantResponse, ModelKey, UnitSummary } from '../types';
import { RiskIndicator } from './RiskText';

interface AssistantPageProps {
  units: UnitSummary[];
  initialUnitId?: string;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  meta?: {
    mode: AssistantResponse['mode'];
    model_used: string;
    fallback_reason?: string;
    unit_code: string;
  };
}

const SUGGESTED_QUESTIONS = [
  'Why is this storage unit flagged at its current risk level, and what should we do first?',
  'What aeration schedule and humidity constraints apply to this grain right now?',
  'How can our team verify whether this predicted risk reflects actual grain spoilage?',
  'Assess the CO₂ respiration level and potential mycotoxin risk window for this lot.',
];

// Safe React markdown renderer (bold, headings, lists — zero dangerouslySetInnerHTML)
function FormattedAssistantText({ text }: { text: string }) {
  const lines = text.split('\n');

  function renderInline(line: string) {
    const parts = line.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g);
    return parts.map((part, idx) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return (
          <strong key={idx} className="font-semibold text-[#132A1E]">
            {part.slice(2, -2)}
          </strong>
        );
      }
      if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        return (
          <em key={idx} className="italic text-[#3F4D44]">
            {part.slice(1, -1)}
          </em>
        );
      }
      return <span key={idx}>{part}</span>;
    });
  }

  return (
    <div className="space-y-2 text-sm text-[#1F2D24] leading-relaxed">
      {lines.map((raw, idx) => {
        const line = raw.trim();
        if (!line) return <div key={idx} className="h-1" />;
        if (line.startsWith('### ')) {
          return (
            <h4 key={idx} className="text-sm font-semibold text-[#132A1E] pt-1">
              {renderInline(line.slice(4))}
            </h4>
          );
        }
        if (line.startsWith('## ')) {
          return (
            <h3 key={idx} className="text-base font-semibold text-[#132A1E] pt-1">
              {renderInline(line.slice(3))}
            </h3>
          );
        }
        if (line.startsWith('- ') || line.startsWith('* ')) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span className="text-[#1B5E3A] mt-1.5 text-[10px]">•</span>
              <span>{renderInline(line.slice(2))}</span>
            </div>
          );
        }
        if (/^\d+\.\s/.test(line)) {
          const match = line.match(/^(\d+\.)\s+(.*)$/);
          if (match) {
            return (
              <div key={idx} className="flex items-start gap-2 pl-1">
                <span className="font-mono text-xs font-semibold text-[#1B5E3A] mt-0.5">{match[1]}</span>
                <span>{renderInline(match[2])}</span>
              </div>
            );
          }
        }
        return <p key={idx}>{renderInline(line)}</p>;
      })}
    </div>
  );
}

export function AssistantPage({ units, initialUnitId }: AssistantPageProps) {
  const defaultUnitId =
    initialUnitId || units.find((u) => u.predicted_risk === 'Critical')?.id || units[0]?.id || 'unit-w3';

  const [selectedUnitId, setSelectedUnitId] = useState<string>(defaultUnitId);
  const [modelKey, setModelKey] = useState<ModelKey>('random_forest');
  const [preferFallback, setPreferFallback] = useState<boolean>(false);
  const [question, setQuestion] = useState<string>('');
  const [asking, setAsking] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [latestResponse, setLatestResponse] = useState<AssistantResponse | null>(null);
  const [expandedGuidelineId, setExpandedGuidelineId] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialUnitId) setSelectedUnitId(initialUnitId);
  }, [initialUnitId]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, asking]);

  async function askAssistant(promptText: string) {
    const trimmed = promptText.trim();
    if (!trimmed || asking) return;
    setErrorMsg(null);
    setAsking(true);

    const userTurn: ChatTurn = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: trimmed,
    };
    setTurns((prev) => [...prev, userTurn]);
    setQuestion('');

    try {
      const res = await fetch('/api/assistant/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unit_id: selectedUnitId,
          question: trimmed,
          model_key: modelKey,
          prefer_rule_fallback: preferFallback,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setErrorMsg(json.error || 'Assistant request failed.');
      } else {
        const data = json as AssistantResponse;
        setLatestResponse(data);
        setTurns((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            text: data.answer,
            meta: {
              mode: data.mode,
              model_used: data.model_used,
              fallback_reason: data.fallback_reason,
              unit_code: data.unit_context.unit_code,
            },
          },
        ]);
      }
    } catch {
      setErrorMsg('Unable to connect to the GrainGuard AI assistant endpoint.');
    } finally {
      setAsking(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    askAssistant(question);
  }

  const activeUnit = units.find((u) => u.id === selectedUnitId);

  return (
    <div className="space-y-6">
      {/* Context & Reasoning Mode Bar */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl p-5">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
          <div>
            <label className="block text-xs font-medium text-[#5A675F] mb-1.5">Active Storage Unit Context</label>
            <select
              value={selectedUnitId}
              onChange={(e) => setSelectedUnitId(e.target.value)}
              className="w-full h-10 px-3 text-sm bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B]"
            >
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.code} ({u.grain_type}) — {u.predicted_risk}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5A675F] mb-1.5">ML + SHAP Evidence Source</label>
            <select
              value={modelKey}
              onChange={(e) => setModelKey(e.target.value as ModelKey)}
              className="w-full h-10 px-3 text-sm bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B]"
            >
              <option value="random_forest">Random Forest + Exact SHAP</option>
              <option value="gradient_boosting">Gradient Boosting + Exact SHAP</option>
              <option value="logistic_regression">Logistic Regression + Exact SHAP</option>
            </select>
          </div>

          <div>
            <span className="block text-xs font-medium text-[#5A675F] mb-1.5">Decision Engine Mode</span>
            <div className="flex items-center gap-1 p-1 bg-[#F1F3EE] rounded-lg h-10">
              <button
                type="button"
                onClick={() => setPreferFallback(false)}
                className={`flex-1 h-8 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  !preferFallback ? 'bg-white text-[#17211B] shadow-xs' : 'text-[#5A675F]'
                }`}
              >
                LLM + TF-IDF RAG
              </button>
              <button
                type="button"
                onClick={() => setPreferFallback(true)}
                className={`flex-1 h-8 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  preferFallback ? 'bg-white text-[#17211B] shadow-xs' : 'text-[#5A675F]'
                }`}
              >
                Rule-Based Fallback
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Main Split: Conversation (7 cols) + Agent Evidence Inspector (5 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Conversation Panel */}
        <section className="lg:col-span-7 bg-white border border-[#E5E7E1] rounded-xl flex flex-col min-h-[600px] max-h-[760px]">
          <div className="px-6 py-4 border-b border-[#ECEEE8] flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[#17211B]">GrainGuard AI Decision Agent</h2>
              <p className="text-xs text-[#5A675F]">
                Analyzes SQLite telemetry, ML probabilities, exact SHAP attributions, and TF-IDF retrieved guidelines
              </p>
            </div>
            {turns.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setTurns([]);
                  setLatestResponse(null);
                }}
                className="text-xs text-[#5A675F] hover:text-[#17211B] underline cursor-pointer whitespace-nowrap"
              >
                Clear session
              </button>
            )}
          </div>

          {/* Message History */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
            {turns.length === 0 ? (
              <div className="space-y-5 py-4">
                <div>
                  <p className="text-sm font-medium text-[#17211B]">
                    Ask about {activeUnit ? `${activeUnit.code} (${activeUnit.name})` : 'your storage units'}
                  </p>
                  <p className="text-xs text-[#5A675F] mt-1 leading-relaxed">
                    Every answer inspects the unit’s latest environmental telemetry, runs the selected ML classifier and
                    exact Shapley explanation, retrieves matching FAO/FCI/ASABE/IRRI guidelines via TF-IDF + cosine
                    similarity, and falls back deterministically if the LLM API is unavailable.
                  </p>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-medium text-[#5A675F]">Suggested Operator Questions</p>
                  <div className="grid grid-cols-1 gap-2">
                    {SUGGESTED_QUESTIONS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => askAssistant(q)}
                        className="text-left px-4 py-3 text-xs text-[#1F2D24] bg-[#F8FAF7] hover:bg-[#EFF5F0] border border-[#E2E8DF] rounded-lg transition-colors cursor-pointer"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              turns.map((t) => (
                <div key={t.id} className={t.role === 'user' ? 'flex justify-end' : 'space-y-2'}>
                  {t.role === 'user' ? (
                    <div className="max-w-[85%] bg-[#132A1E] text-[#F4F6F2] px-4 py-3 rounded-xl text-sm leading-relaxed">
                      {t.text}
                    </div>
                  ) : (
                    <div className="bg-[#FAFBF9] border border-[#E5E7E1] rounded-xl p-5 space-y-3">
                      {t.meta && (
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#5A675F] pb-2 border-b border-[#ECEEE8]">
                          <span className="font-medium text-[#17211B]">{t.meta.unit_code}</span>
                          <span aria-hidden="true">·</span>
                          <span>{t.meta.model_used}</span>
                          {t.meta.fallback_reason && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#92400E]">{t.meta.fallback_reason}</span>
                            </>
                          )}
                        </div>
                      )}
                      <FormattedAssistantText text={t.text} />
                    </div>
                  )}
                </div>
              ))
            )}

            {asking && (
              <div className="p-4 bg-[#FAFBF9] border border-[#E5E7E1] rounded-xl text-xs text-[#5A675F]">
                Inspecting sensor telemetry, computing exact SHAP attributions, retrieving TF-IDF guidelines, and
                synthesizing recommendations...
              </div>
            )}

            {errorMsg && (
              <div className="p-3 bg-[#FEF2F2] border border-[#FECACA] rounded-lg text-xs text-[#991B1B]">
                {errorMsg}
              </div>
            )}

            <div ref={chatEndRef} />
          </div>

          {/* Input Composer */}
          <form onSubmit={handleSubmit} className="p-4 border-t border-[#ECEEE8] flex items-center gap-2.5">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={`Ask about ${activeUnit?.code ?? 'storage unit'} conditions, SHAP factors, or aeration steps...`}
              className="flex-1 h-11 px-4 text-sm bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B] focus:outline-none focus:ring-2 focus:ring-[#1B5E3A]/30"
            />
            <button
              type="submit"
              disabled={asking || !question.trim()}
              className="inline-flex items-center gap-1.5 h-11 px-5 text-sm font-medium text-white bg-[#1B5E3A] hover:bg-[#14482C] rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Send className="w-4 h-4" />
              Ask
            </button>
          </form>
        </section>

        {/* Agent Context, SHAP Summary & TF-IDF RAG Evidence Inspector */}
        <aside className="lg:col-span-5 space-y-6">
          {/* Active Telemetry & ML Context */}
          <section className="bg-white border border-[#E5E7E1] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#ECEEE8]">
              <h3 className="text-sm font-semibold text-[#17211B]">
                Unit Telemetry &amp; SHAP Context
              </h3>
              {activeUnit && (
                <RiskIndicator
                  risk={latestResponse?.unit_context.predicted_risk ?? activeUnit.predicted_risk}
                  compact
                />
              )}
            </div>

            {activeUnit?.latest_reading ? (
              <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#5A675F]">Commodity</span>
                  <span className="font-medium text-[#17211B]">{activeUnit.grain_type}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#5A675F]">Temperature</span>
                  <span className="font-mono tabular-nums text-[#17211B]">
                    {activeUnit.latest_reading.temperature.toFixed(1)}°C
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#5A675F]">Humidity</span>
                  <span className="font-mono tabular-nums text-[#17211B]">
                    {activeUnit.latest_reading.humidity.toFixed(1)}%
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#5A675F]">Moisture</span>
                  <span className="font-mono tabular-nums text-[#17211B]">
                    {activeUnit.latest_reading.moisture.toFixed(2)}%
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#5A675F]">CO₂</span>
                  <span className="font-mono tabular-nums text-[#17211B]">
                    {activeUnit.latest_reading.co2 !== null
                      ? `${Math.round(activeUnit.latest_reading.co2)} ppm`
                      : 'Imputed'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#5A675F]">Duration</span>
                  <span className="font-mono tabular-nums text-[#17211B]">
                    {activeUnit.latest_reading.storage_days} days
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[#5A675F]">Select a storage unit to inspect telemetry.</p>
            )}

            {latestResponse && (
              <>
                <div className="pt-3 border-t border-[#ECEEE8] space-y-2">
                  <p className="text-xs font-medium text-[#5A675F]">Top SHAP Factors Examined</p>
                  {latestResponse.unit_context.top_shap_factors.slice(0, 3).map((f) => (
                    <div key={f.feature} className="flex items-center justify-between text-xs">
                      <span className="text-[#27332C]">
                        {f.label.split(' (')[0]} ({f.display_value})
                      </span>
                      <span
                        className={`font-mono tabular-nums font-semibold ${
                          f.shap_value >= 0 ? 'text-[#C2410C]' : 'text-[#15803D]'
                        }`}
                      >
                        {f.shap_value >= 0 ? '+' : ''}
                        {(f.shap_value * 100).toFixed(1)} pp
                      </span>
                    </div>
                  ))}
                </div>

                <div className="pt-3 border-t border-[#ECEEE8] space-y-2">
                  <p className="text-xs font-medium text-[#5A675F]">Structured Preventive Actions</p>
                  {latestResponse.recommended_actions.map((act, i) => (
                    <div key={i} className="text-xs space-y-0.5 py-1.5 border-b border-[#F4F6F2] last:border-b-0">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`font-semibold ${
                            act.priority === 'Immediate'
                              ? 'text-[#B91C1C]'
                              : act.priority === 'Scheduled'
                                ? 'text-[#B45309]'
                                : 'text-[#15803D]'
                          }`}
                        >
                          {act.priority}
                        </span>
                      </div>
                      <p className="text-[#17211B] font-medium leading-snug">{act.action}</p>
                      <p className="text-[#5A675F] leading-snug">{act.rationale}</p>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>

          {/* Retrieved Guidelines via TF-IDF + Cosine Similarity */}
          <section className="bg-white border border-[#E5E7E1] rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2 pb-3 border-b border-[#ECEEE8]">
              <BookOpen className="w-4 h-4 text-[#1B5E3A]" />
              <div>
                <h3 className="text-sm font-semibold text-[#17211B]">
                  Retrieved Verified Guidelines (TF-IDF RAG)
                </h3>
                <p className="text-[11px] text-[#5A675F]">
                  Ranked by TF-IDF vector cosine similarity against operator query &amp; SHAP context
                </p>
              </div>
            </div>

            {!latestResponse ? (
              <p className="text-xs text-[#5A675F] leading-relaxed py-2">
                Submit a question to inspect the top-ranked FAO, FCI, ASABE, IRRI, and ISO guideline passages retrieved
                via TF-IDF + cosine similarity.
              </p>
            ) : (
              <div className="divide-y divide-[#F0F2ED]">
                {latestResponse.retrieved_guidelines.map((g) => {
                  const isOpen = expandedGuidelineId === g.id;
                  return (
                    <div key={g.id} className="py-3 first:pt-1 last:pb-0 space-y-1.5">
                      <div className="flex items-baseline justify-between gap-2 text-[11px] text-[#5A675F]">
                        <span className="font-mono font-medium text-[#1B5E3A]">{g.id}</span>
                        <span className="font-mono tabular-nums">
                          Cosine: {g.similarity_score.toFixed(3)} · {g.grain_scope}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpandedGuidelineId(isOpen ? null : g.id)}
                        className="text-left text-xs font-semibold text-[#17211B] hover:text-[#1B5E3A] transition-colors cursor-pointer"
                      >
                        {g.title}
                      </button>
                      <p className="text-[11px] text-[#5A675F]">{g.source}</p>
                      {g.matched_terms.length > 0 && (
                        <p className="text-[11px] text-[#6B7870]">
                          Matched terms: <span className="font-mono">{g.matched_terms.join(', ')}</span>
                        </p>
                      )}
                      {isOpen && (
                        <p className="text-xs text-[#344038] leading-relaxed pt-1.5">{g.content}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
