import type { ReactNode } from 'react';

export type StepState = 'done' | 'active' | 'pending' | 'failed';

interface PipelineStepProps {
  title: string;
  detail?: ReactNode;
  state: StepState;
  isLast?: boolean;
}

const DOT_STYLES: Record<StepState, string> = {
  done: 'bg-emerald-500 border-emerald-500',
  active: 'bg-orange-500 border-orange-500 animate-pulse',
  pending: 'bg-transparent border-neutral-600',
  failed: 'bg-rose-500 border-rose-500',
};

const LINE_STYLES: Record<StepState, string> = {
  done: 'bg-emerald-500',
  active: 'bg-neutral-700',
  pending: 'bg-neutral-700',
  failed: 'bg-neutral-700',
};

export function PipelineStep({ title, detail, state, isLast }: PipelineStepProps) {
  return (
    <div className="flex gap-4">
      <div className="flex flex-col items-center">
        <div className={`h-4 w-4 shrink-0 rounded-full border-2 ${DOT_STYLES[state]}`} />
        {!isLast && <div className={`w-0.5 grow ${LINE_STYLES[state]}`} style={{ minHeight: 32 }} />}
      </div>
      <div className={`pb-8 ${state === 'pending' ? 'opacity-50' : ''}`}>
        <p className="font-medium text-white">{title}</p>
        {detail && <div className="mt-0.5 text-sm text-neutral-400">{detail}</div>}
      </div>
    </div>
  );
}
