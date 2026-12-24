import type { EnvelopeStatus } from '@hand-sign/shared';
import { STATUS_LABEL } from '../lib/format';

const STYLE_MAP: Record<EnvelopeStatus, string> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-200',
  pending_counterparty: 'bg-amber-50 text-amber-800 border-amber-200',
  completed: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  voided: 'bg-rose-50 text-rose-800 border-rose-200',
  expired: 'bg-stone-100 text-stone-600 border-stone-200',
};

export function StatusBadge({ status }: { status: EnvelopeStatus }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap ${STYLE_MAP[status]}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />
      {STATUS_LABEL[status]}
    </span>
  );
}
