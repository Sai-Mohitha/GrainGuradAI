import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  BrainCircuit,
  LayoutDashboard,
  Menu,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { OverviewResponse } from './types';
import { AssistantPage } from './components/AssistantPage';
import { BrandLogo } from './components/BrandLogo';
import { ExplainableAiPage, type CustomExplainInputs } from './components/ExplainableAiPage';
import { MonitoringPage } from './components/MonitoringPage';
import { OverviewPage } from './components/OverviewPage';
import { PredictionPage } from './components/PredictionPage';

type PageId = 'overview' | 'monitoring' | 'prediction' | 'explainability' | 'assistant';

const NAV_ITEMS: Array<{
  id: PageId;
  label: string;
  subtitle: string;
  Icon: typeof LayoutDashboard;
}> = [
  {
    id: 'overview',
    label: 'Overview Dashboard',
    subtitle: 'Fleet KPIs, trends & active alerts',
    Icon: LayoutDashboard,
  },
  {
    id: 'monitoring',
    label: 'Storage Monitoring',
    subtitle: 'Sensor telemetry, manual & CSV import',
    Icon: Activity,
  },
  {
    id: 'prediction',
    label: 'ML Risk Prediction',
    subtitle: 'RF, GB, LogReg, Isolation Forest & Forecast',
    Icon: BrainCircuit,
  },
  {
    id: 'explainability',
    label: 'Explainable AI (SHAP)',
    subtitle: 'Exact Shapley attributions & beeswarm',
    Icon: Sparkles,
  },
  {
    id: 'assistant',
    label: 'GrainGuard AI Assistant',
    subtitle: 'TF-IDF RAG & preventive agent',
    Icon: Bot,
  },
];

export default function App() {
  const [activePage, setActivePage] = useState<PageId>('overview');
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState<boolean>(true);
  const [focusedUnitId, setFocusedUnitId] = useState<string | undefined>(undefined);
  const [customExplainInputs, setCustomExplainInputs] = useState<CustomExplainInputs | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [resetting, setResetting] = useState<boolean>(false);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const res = await fetch('/api/overview');
      if (res.ok) {
        const json = (await res.json()) as OverviewResponse;
        setOverview(json);
      }
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  async function handleAcknowledgeAlert(alertId: number) {
    const res = await fetch(`/api/alerts/${alertId}/acknowledge`, { method: 'POST' });
    if (res.ok) {
      await loadOverview();
    }
  }

  async function handleResetDemo() {
    setResetting(true);
    try {
      const res = await fetch('/api/demo/reset', { method: 'POST' });
      if (res.ok) {
        await loadOverview();
      }
    } finally {
      setResetting(false);
    }
  }

  function navigateTo(page: PageId, unitId?: string) {
    if (unitId) setFocusedUnitId(unitId);
    if (page !== 'explainability') setCustomExplainInputs(null);
    setActivePage(page);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const currentNav = NAV_ITEMS.find((item) => item.id === activePage) ?? NAV_ITEMS[0];
  const units = overview?.units ?? [];

  return (
    <div className="min-h-screen flex bg-[#F8F9F6] text-[#17211B]">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Forest Green Navigation Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-40 h-screen w-64 shrink-0 bg-[#132A1E] text-[#F4F6F2] flex flex-col justify-between transition-transform duration-200 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div>
          {/* Brand Lockup */}
          <div className="px-5 py-6 border-b border-[#214231] flex items-center justify-between">
            <button
              type="button"
              onClick={() => navigateTo('overview')}
              className="flex items-center gap-3 text-left cursor-pointer"
            >
              <BrandLogo className="w-9 h-9 shrink-0" />
              <div className="min-w-0">
                <span className="block font-display text-base font-bold tracking-tight text-white whitespace-nowrap">
                  GrainGuard AI
                </span>
                <span className="block text-[11px] text-[#9BB8A6] truncate">
                  Predictive Storage Risk
                </span>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden p-1 text-[#A7C2B1] hover:text-white"
              aria-label="Close navigation"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Primary Navigation Links */}
          <nav className="px-3 py-5 space-y-1" aria-label="Main navigation">
            {NAV_ITEMS.map(({ id, label, Icon }) => {
              const isActive = activePage === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => navigateTo(id)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer text-left whitespace-nowrap ${
                    isActive
                      ? 'bg-[#1E4431] text-white'
                      : 'text-[#C6D8CC] hover:bg-[#193828] hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0 opacity-90" aria-hidden="true" />
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Quiet Academic Context Footer & Reset Control */}
        <div className="px-5 py-4 border-t border-[#214231] space-y-3 text-[11px] text-[#9BB8A6]">
          <p className="leading-relaxed">
            Wheat &amp; Rice Storage Intelligence · SQLite + ML + Exact SHAP + TF-IDF RAG
          </p>
          <button
            type="button"
            onClick={handleResetDemo}
            disabled={resetting}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-[#E6F0E9] bg-[#1C3D2B] hover:bg-[#254E38] rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${resetting ? 'animate-spin' : ''}`} />
            {resetting ? 'Resetting...' : 'Reset Baseline Data'}
          </button>
        </div>
      </aside>

      {/* Main Workspace Viewport */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean Contextual Top Bar */}
        <header className="sticky top-0 z-20 bg-[#F8F9F6]/95 backdrop-blur-xs border-b border-[#E5E7E1] px-6 lg:px-10 h-16 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-[#17211B] hover:bg-[#ECEEE8] rounded-lg"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-[#5A675F]">
                <span>GrainGuard AI</span>
                <span aria-hidden="true">/</span>
                <span className="text-[#17211B] font-medium truncate">{currentNav.label}</span>
              </div>
              <h1 className="text-base sm:text-lg font-semibold text-[#17211B] truncate leading-tight">
                {currentNav.label}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {activePage !== 'assistant' ? (
              <button
                type="button"
                onClick={() => navigateTo('assistant')}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1B5E3A] hover:bg-[#14482C] rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Open AI Assistant
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigateTo('monitoring')}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1B5E3A] hover:bg-[#14482C] rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Log Sensor Reading
              </button>
            )}
          </div>
        </header>

        {/* Page Content Container */}
        <main className="flex-1 px-6 lg:px-10 py-8 max-w-[1440px] w-full mx-auto">
          {activePage === 'overview' && (
            <OverviewPage
              data={overview}
              loading={loadingOverview}
              onRefresh={loadOverview}
              onAcknowledgeAlert={handleAcknowledgeAlert}
              onNavigate={(page, unitId) => navigateTo(page, unitId)}
            />
          )}

          {activePage === 'monitoring' && (
            <MonitoringPage
              units={units}
              initialUnitId={focusedUnitId}
              onDataMutated={loadOverview}
            />
          )}

          {activePage === 'prediction' && (
            <PredictionPage
              units={units}
              onExplainInputs={(inputs) => {
                setCustomExplainInputs(inputs);
                setActivePage('explainability');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
            />
          )}

          {activePage === 'explainability' && (
            <ExplainableAiPage
              units={units}
              initialUnitId={focusedUnitId}
              customInputs={customExplainInputs}
              onClearCustomInputs={() => setCustomExplainInputs(null)}
            />
          )}

          {activePage === 'assistant' && (
            <AssistantPage units={units} initialUnitId={focusedUnitId} />
          )}
        </main>
      </div>
    </div>
  );
}
