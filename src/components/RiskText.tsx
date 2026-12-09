import { AlertOctagon, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { RiskCategory } from '../types';

export function RiskIndicator({
  risk,
  confidence,
  compact = false,
}: {
  risk: RiskCategory;
  confidence?: number;
  compact?: boolean;
}) {
  const config =
    risk === 'Critical'
      ? {
          color: 'text-[#B91C1C]',
          Icon: AlertOctagon,
        }
      : risk === 'Warning'
        ? {
            color: 'text-[#B45309]',
            Icon: AlertTriangle,
          }
        : {
            color: 'text-[#15803D]',
            Icon: CheckCircle2,
          };

  const { Icon, color } = config;

  return (
    <span className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap ${color} ${compact ? 'text-xs' : 'text-sm'}`}>
      <Icon className={compact ? 'w-3.5 h-3.5 shrink-0' : 'w-4 h-4 shrink-0'} aria-hidden="true" />
      <span>{risk}</span>
      {confidence !== undefined && (
        <span className="font-mono tabular-nums text-[#5A675F] font-normal">
          ({(confidence * 100).toFixed(0)}%)
        </span>
      )}
    </span>
  );
}
